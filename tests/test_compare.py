"""Unit and API tests for Phase 4.3 – Scan Comparison."""

from __future__ import annotations

import os
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import database
from backend.compare import (
    ComparisonValidationError,
    compare_scans,
    normalize_domain,
)
from backend.main import app


def _make_dim(
    dimension: str,
    label: str,
    status: str,
    weight: int,
    *,
    evidence: list[str] | None = None,
    risk_evidence: list[str] | None = None,
    safe_evidence: list[str] | None = None,
    has_conflict: bool = False,
    sub_categories: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "dimension": dimension,
        "label": label,
        "status": status,
        "weight": weight,
        "points_awarded": weight if status == "detected" else 0,
        "evidence": evidence or [],
        "explanation": f"{label} explanation.",
        "has_conflict": has_conflict,
        "risk_evidence": risk_evidence or [],
        "safe_evidence": safe_evidence or [],
        "matched_signal_count": 1 if status != "unknown" else 0,
        "sub_score": 100 if status == "detected" else 0,
        "recommendation": f"Review {label}.",
        "sub_categories": sub_categories or [],
    }


def _make_full_scan(
    *,
    scan_id: int,
    domain: str = "www.redbus.in",
    url: str = "https://www.redbus.in/",
    created_at: str = "2026-12-30T10:00:00+00:00",
    risk_score: int = 40,
    risk_level: str = "Medium",
    scorecard_level: str = "MEDIUM RISK",
    scorecard_color: str = "yellow",
    assessed_risk_score: int | None = 50,
    coverage_percent: float = 80.0,
    confidence_level: str = "high",
    score_source: str = "privacy_policy",
    dimensions: list[dict[str, Any]] | None = None,
    recommendation: dict[str, Any] | None = None,
) -> dict[str, Any]:
    dims = dimensions or [
        _make_dim("advertising_tracking", "Advertising Tracking", "unknown", 25),
        _make_dim("third_party_sharing", "Third-Party Data Sharing", "detected", 25, evidence=["We share data with partners."]),
        _make_dim("sensitive_data_collection", "Sensitive Data Collection", "unknown", 20),
        _make_dim("location_collection", "Location Collection", "detected", 15, evidence=["We use location for boarding points."], sub_categories=["Functional location"]),
        _make_dim("unclear_retention", "Unclear Data Retention", "absent_disclosed", 15, evidence=["Deleted within 30 days."]),
    ]
    rec = recommendation or {
        "recommended_action": "customize_preferences",
        "reason": "Review third-party sharing controls.",
        "manual_guidance": "Open privacy settings in the footer.",
    }
    return {
        "id": scan_id,
        "url": url,
        "domain": domain,
        "page_title": "Test Site",
        "risk_score": risk_score,
        "risk_level": risk_level,
        "findings": [],
        "signals": {},
        "summary": "Summary text.",
        "created_at": created_at,
        "assessed_risk_score": assessed_risk_score,
        "coverage_percent": coverage_percent,
        "confidence_level": confidence_level,
        "score_source": score_source,
        "scorecard_level": scorecard_level,
        "scorecard_color": scorecard_color,
        "result_json": {
            "privacy_score": {
                "risk_score": risk_score,
                "risk_level": risk_level,
                "scorecard_level": scorecard_level,
                "scorecard_color": scorecard_color,
                "assessed_risk_score": assessed_risk_score,
                "coverage_percent": coverage_percent,
                "confidence_level": confidence_level,
                "score_source": score_source,
                "dimensions": dims,
            },
            "recommendation": rec,
        },
    }


def _save_scan_to_db(db_path: str, scan: dict[str, Any]) -> int:
    return database.save_scan(
        url=scan["url"],
        domain=scan["domain"],
        page_title=scan["page_title"],
        risk_score=scan["risk_score"],
        risk_level=scan["risk_level"],
        findings=scan["findings"],
        signals=scan["signals"],
        summary=scan["summary"],
        assessed_risk_score=scan.get("assessed_risk_score"),
        coverage_percent=scan.get("coverage_percent"),
        confidence_level=scan.get("confidence_level"),
        score_source=scan.get("score_source"),
        scorecard_level=scan.get("scorecard_level"),
        scorecard_color=scan.get("scorecard_color"),
        result_payload=scan.get("result_json"),
        db_path=db_path,
    )


@pytest.fixture()
def test_client(tmp_path, monkeypatch):
    db_file = str(tmp_path / "compare_test.db")
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", db_file)
    database.init_db(db_file)
    with TestClient(app) as client:
        yield client, db_file


def test_normalize_domain_www_and_subdomains():
    assert normalize_domain("WWW.RedBus.IN.") == "redbus.in"
    assert normalize_domain("www.redbus.in:443") == "redbus.in"
    assert normalize_domain("", "https://www.example.com/privacy") == "example.com"
    assert normalize_domain("shop.example.com") != normalize_domain("blog.example.com")
    assert normalize_domain("app.example.com") != normalize_domain("example.com")


def test_compare_same_domain_www_normalization_and_chronological_order():
    older = _make_full_scan(
        scan_id=1,
        domain="www.redbus.in",
        created_at="2026-12-20T09:00:00+00:00",
        risk_score=40,
    )
    newer = _make_full_scan(
        scan_id=2,
        domain="redbus.in",
        created_at="2027-01-02T09:00:00+00:00",
        risk_score=65,
        risk_level="High",
        scorecard_level="HIGH RISK",
        scorecard_color="red",
    )
    # Pass newer first to verify automatic chronological ordering.
    res = compare_scans(newer, older)
    assert res.domain == "redbus.in"
    assert res.previous_scan.id == 1
    assert res.latest_scan.id == 2
    assert res.score_delta == 25
    assert res.risk_trend == "increased"
    assert "+25" in res.risk_trend_label


def test_compare_rejects_different_domains_subdomains_and_same_id():
    s1 = _make_full_scan(scan_id=1, domain="shop.example.com")
    s2 = _make_full_scan(scan_id=2, domain="blog.example.com")
    with pytest.raises(ComparisonValidationError, match="different websites"):
        compare_scans(s1, s2)

    s3 = _make_full_scan(scan_id=3, domain="example.com")
    with pytest.raises(ComparisonValidationError, match="different websites"):
        compare_scans(s1, s3)

    with pytest.raises(ComparisonValidationError, match="two different scans"):
        compare_scans(s1, s1)


def test_compare_score_trends_increased_decreased_unchanged():
    base = _make_full_scan(scan_id=1, risk_score=50, created_at="2026-12-01T00:00:00+00:00")
    higher = _make_full_scan(scan_id=2, risk_score=75, created_at="2026-12-02T00:00:00+00:00")
    lower = _make_full_scan(scan_id=3, risk_score=25, created_at="2026-12-02T00:00:00+00:00")
    same = _make_full_scan(scan_id=4, risk_score=50, created_at="2026-12-02T00:00:00+00:00")

    inc = compare_scans(base, higher)
    assert inc.risk_trend == "increased" and inc.score_delta == 25

    dec = compare_scans(base, lower)
    assert dec.risk_trend == "decreased" and dec.score_delta == -25
    # Must not claim "improved privacy" solely from lower score.
    assert "improved privacy" not in dec.summary.lower()

    unch = compare_scans(base, same)
    assert unch.risk_trend == "unchanged" and unch.score_delta == 0


def test_compare_all_dimension_transitions_and_evidence_subcat_diffs():
    prev = _make_full_scan(
        scan_id=1,
        risk_score=40,
        created_at="2026-12-01T00:00:00+00:00",
        dimensions=[
            # unknown -> detected (newly_detected)
            _make_dim("advertising_tracking", "Advertising Tracking", "unknown", 25),
            # detected -> absent_disclosed (no_longer_detected)
            _make_dim(
                "third_party_sharing",
                "Third-Party Data Sharing",
                "detected",
                25,
                evidence=["We sell data to advertisers."],
                sub_categories=["Advertising sharing"],
                has_conflict=True,
                risk_evidence=["We sell data to advertisers."],
                safe_evidence=["We do not rent emails."],
            ),
            # detected -> unknown (became_unspecified — NOT resolved!)
            _make_dim(
                "sensitive_data_collection",
                "Sensitive Data Collection",
                "detected",
                20,
                evidence=["We collect government ID numbers."],
            ),
            # detected -> detected (unchanged_risk + evidence/subcat/conflict change)
            _make_dim(
                "location_collection",
                "Location Collection",
                "detected",
                15,
                evidence=["We use location for boarding points."],
                sub_categories=["Functional location"],
            ),
            # absent_disclosed -> absent_disclosed (unchanged_limited)
            _make_dim("unclear_retention", "Unclear Data Retention", "absent_disclosed", 15, evidence=["Retained 30 days."]),
        ],
    )
    latest = _make_full_scan(
        scan_id=2,
        risk_score=40,
        created_at="2026-12-10T00:00:00+00:00",
        dimensions=[
            _make_dim(
                "advertising_tracking",
                "Advertising Tracking",
                "detected",
                25,
                evidence=["We use ad tracking pixels."],
            ),
            _make_dim(
                "third_party_sharing",
                "Third-Party Data Sharing",
                "absent_disclosed",
                25,
                evidence=["We never sell personal data."],
                sub_categories=["No ad sharing"],
                has_conflict=False,
            ),
            _make_dim("sensitive_data_collection", "Sensitive Data Collection", "unknown", 20),
            _make_dim(
                "location_collection",
                "Location Collection",
                "detected",
                15,
                evidence=["We use location for boarding points.", "Background GPS tracking enabled."],
                sub_categories=["Functional location", "Continuous/background tracking"],
                has_conflict=True,
            ),
            _make_dim("unclear_retention", "Unclear Data Retention", "absent_disclosed", 15, evidence=["Retained 30 days."]),
        ],
    )

    res = compare_scans(prev, latest)
    by_key = {d.dimension: d for d in res.dimensions}

    assert by_key["advertising_tracking"].change_type == "newly_detected"
    assert by_key["advertising_tracking"].added_evidence == ["We use ad tracking pixels."]

    assert by_key["third_party_sharing"].change_type == "no_longer_detected"
    assert by_key["third_party_sharing"].conflict_change == "resolved"
    assert "We sell data to advertisers." in by_key["third_party_sharing"].removed_evidence
    assert "We never sell personal data." in by_key["third_party_sharing"].added_evidence
    assert by_key["third_party_sharing"].removed_sub_categories == ["Advertising sharing"]
    assert by_key["third_party_sharing"].added_sub_categories == ["No ad sharing"]

    assert by_key["sensitive_data_collection"].change_type == "became_unspecified"
    assert "sensitive_data_collection" in res.became_unspecified_dimensions
    assert "sensitive_data_collection" not in res.no_longer_detected_dimensions
    assert "does not confirm" in by_key["sensitive_data_collection"].summary.lower()

    assert by_key["location_collection"].change_type == "unchanged_risk"
    assert by_key["location_collection"].conflict_change == "introduced"
    assert by_key["location_collection"].added_evidence == ["Background GPS tracking enabled."]
    assert by_key["location_collection"].added_sub_categories == ["Continuous/background tracking"]

    assert by_key["unclear_retention"].change_type == "unchanged_limited"
    assert res.newly_detected_dimensions == ["advertising_tracking"]
    assert res.no_longer_detected_dimensions == ["third_party_sharing"]
    assert res.became_unspecified_dimensions == ["sensitive_data_collection"]


def test_compare_additional_transitions_limited_and_unspecified():
    prev = _make_full_scan(
        scan_id=1,
        created_at="2026-12-01T00:00:00+00:00",
        dimensions=[
            _make_dim("advertising_tracking", "Advertising Tracking", "absent_disclosed", 25),
            _make_dim("third_party_sharing", "Third-Party Data Sharing", "unknown", 25),
            _make_dim("sensitive_data_collection", "Sensitive Data Collection", "unknown", 20),
            _make_dim("location_collection", "Location Collection", "absent_disclosed", 15),
            _make_dim("unclear_retention", "Unclear Data Retention", "detected", 15, has_conflict=True),
        ],
    )
    latest = _make_full_scan(
        scan_id=2,
        created_at="2026-12-05T00:00:00+00:00",
        dimensions=[
            _make_dim("advertising_tracking", "Advertising Tracking", "detected", 25),
            _make_dim("third_party_sharing", "Third-Party Data Sharing", "absent_disclosed", 25),
            _make_dim("sensitive_data_collection", "Sensitive Data Collection", "unknown", 20),
            _make_dim("location_collection", "Location Collection", "unknown", 15),
            _make_dim("unclear_retention", "Unclear Data Retention", "detected", 15, has_conflict=True),
        ],
    )
    res = compare_scans(prev, latest)
    by_key = {d.dimension: d for d in res.dimensions}

    assert by_key["advertising_tracking"].change_type == "newly_detected"
    assert "explicitly limited" in by_key["advertising_tracking"].summary.lower()
    assert by_key["third_party_sharing"].change_type == "newly_limited"
    assert by_key["sensitive_data_collection"].change_type == "still_unspecified"
    assert by_key["location_collection"].change_type == "became_unspecified"
    assert by_key["unclear_retention"].conflict_change == "unchanged_conflict"


def test_compare_legacy_scan_and_coverage_source_warnings():
    legacy = {
        "id": 1,
        "url": "https://example.com/",
        "domain": "example.com",
        "page_title": "Legacy",
        "risk_score": 60,
        "risk_level": "Medium",
        "findings": [{"id": "legacy_f", "title": "Old Finding"}],
        "signals": {},
        "summary": "Legacy summary",
        "created_at": "2026-11-01T00:00:00+00:00",
        "result_json": None,
    }
    modern = _make_full_scan(
        scan_id=2,
        domain="example.com",
        url="https://example.com/",
        created_at="2026-12-01T00:00:00+00:00",
        risk_score=25,
    )
    res_legacy = compare_scans(legacy, modern)
    assert res_legacy.has_full_dimension_data is False
    assert all(d.change_type == "unavailable" for d in res_legacy.dimensions)
    assert any("not fabricated" in w.lower() for w in res_legacy.warnings)
    assert res_legacy.score_delta == -35
    assert res_legacy.latest_recommendation is not None

    # Coverage drop + different score_source warnings
    s_policy = _make_full_scan(
        scan_id=10,
        domain="example.com",
        created_at="2026-12-01T00:00:00+00:00",
        risk_score=50,
        coverage_percent=80.0,
        confidence_level="high",
        score_source="privacy_policy",
    )
    s_fallback = _make_full_scan(
        scan_id=11,
        domain="example.com",
        created_at="2026-12-15T00:00:00+00:00",
        risk_score=20,
        coverage_percent=20.0,
        confidence_level="low",
        score_source="observed_text_fallback",
    )
    res_warn = compare_scans(s_policy, s_fallback)
    joined_warnings = " ".join(res_warn.warnings).lower()
    assert "different score sources" in joined_warnings
    assert "coverage decreased" in joined_warnings
    assert "confidence dropped" in joined_warnings
    assert res_warn.coverage_delta == -60.0


def test_api_history_compare_endpoint_and_validation(test_client):
    client, db_file = test_client

    id1 = _save_scan_to_db(
        db_file,
        _make_full_scan(scan_id=0, domain="www.redbus.in", risk_score=40, coverage_percent=60.0),
    )
    id2 = _save_scan_to_db(
        db_file,
        _make_full_scan(scan_id=0, domain="redbus.in", risk_score=65, coverage_percent=80.0),
    )
    id_other = _save_scan_to_db(
        db_file,
        _make_full_scan(scan_id=0, domain="other-site.com", risk_score=20),
    )

    # Same ID -> 400
    r_same = client.get(f"/api/history/compare?previous_id={id1}&latest_id={id1}")
    assert r_same.status_code == 400

    # Missing ID -> 404
    r_missing = client.get(f"/api/history/compare?previous_id={id1}&latest_id=99999")
    assert r_missing.status_code == 404
    r_missing_prev = client.get(f"/api/history/compare?previous_id=99999&latest_id={id2}")
    assert r_missing_prev.status_code == 404

    # Different domains -> 400
    r_diff = client.get(f"/api/history/compare?previous_id={id1}&latest_id={id_other}")
    assert r_diff.status_code == 400

    # Valid same-domain comparison (passed reversed -> auto-ordered)
    r_ok = client.get(f"/api/history/compare?previous_id={id2}&latest_id={id1}")
    assert r_ok.status_code == 200
    body = r_ok.json()
    assert body["previous_scan"]["id"] == id1
    assert body["latest_scan"]["id"] == id2
    assert body["score_delta"] == 25
    assert body["risk_trend"] == "increased"
    assert len(body["dimensions"]) == 5

    # Ensure existing GET /api/history/{scan_id} still works properly
    r_detail = client.get(f"/api/history/{id1}")
    assert r_detail.status_code == 200
    assert r_detail.json()["id"] == id1

    # Non-integer path parameter still fails validation on the dynamic route
    r_invalid_id = client.get("/api/history/not-an-id")
    assert r_invalid_id.status_code == 422

    # Ensure existing DELETE /api/history/{scan_id} still works properly
    r_del = client.delete(f"/api/history/{id_other}")
    assert r_del.status_code == 200
    assert r_del.json() == {"deleted": True, "scan_id": id_other}
    assert client.get(f"/api/history/{id_other}").status_code == 404


def test_history_compare_route_registered_before_dynamic_scan_id(test_client):
    client, _db_file = test_client

    route_paths = [
        getattr(route, "path", "")
        for route in app.routes
        if "GET" in (getattr(route, "methods", set()) or set())
    ]
    assert "/api/history/compare" in route_paths
    assert "/api/history/{scan_id}" in route_paths
    assert route_paths.index("/api/history/compare") < route_paths.index("/api/history/{scan_id}")

    openapi_paths = client.get("/openapi.json").json()["paths"]
    assert "/api/history/compare" in openapi_paths
    assert "/api/history/{scan_id}" in openapi_paths
