"""Integration tests for the ConsentGuard AI FastAPI endpoints."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend.main import app


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "test_consentguard.db"
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(db_file))
    with TestClient(app) as test_client:
        yield test_client


def test_health_endpoint(client: TestClient):
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {
        "status": "ok",
        "service": "ConsentGuard AI",
        "version": "1.0.0",
    }


def test_rules_endpoint(client: TestClient):
    res = client.get("/api/rules")
    assert res.status_code == 200
    body = res.json()
    assert body["count"] >= 5
    assert isinstance(body["rules"], list)


def test_analyze_empty_input_returns_clear_400(client: TestClient):
    res = client.post(
        "/api/analyze",
        json={"url": "https://empty.example", "text": "   "},
    )
    assert res.status_code == 400
    assert "Provide non-empty consent/policy 'text'" in res.json()["detail"]


def test_analyze_history_reports_stats_and_delete_flow(client: TestClient):
    payload = {
        "url": "https://shop.example.com/cookies",
        "page_title": "Shop Cookies",
        "text": "We share data with advertisers for targeted advertising and retain it indefinitely.",
        "signals": {
            "prechecked_boxes": 1,
            "missing_reject_all": True,
            "consent_banner_detected": True,
            "has_privacy_policy_link": True,
        },
        "save_to_history": True,
    }
    analyze_res = client.post("/api/analyze", json=payload)
    assert analyze_res.status_code == 200
    data = analyze_res.json()
    assert data["domain"] == "shop.example.com"
    assert data["risk_score"] >= 50
    assert data["risk_level"] in ("High", "Critical")
    scan_id = data["scan_id"]
    assert isinstance(scan_id, int)

    # Risk reports list & detail
    reports_res = client.get("/api/reports")
    assert reports_res.status_code == 200
    reports_body = reports_res.json()
    assert reports_body["count"] == 1
    assert reports_body["stats"]["total_scans"] == 1
    assert reports_body["reports"][0]["id"] == scan_id

    report_detail = client.get(f"/api/reports/{scan_id}")
    assert report_detail.status_code == 200
    assert report_detail.json()["domain"] == "shop.example.com"

    missing_report = client.get("/api/reports/99999")
    assert missing_report.status_code == 404
    assert "scan_id=99999" in missing_report.json()["detail"]

    # History & stats
    hist_res = client.get("/api/history")
    assert hist_res.status_code == 200
    assert hist_res.json()["count"] == 1

    stats_res = client.get("/api/stats")
    assert stats_res.status_code == 200
    assert stats_res.json()["high_risk_count"] == 1

    # Delete
    del_res = client.delete(f"/api/history/{scan_id}")
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] is True

    missing_del = client.delete(f"/api/history/{scan_id}")
    assert missing_del.status_code == 404


def test_privacy_qa_endpoints_and_validation(client: TestClient):
    # General question
    res_general = client.post(
        "/api/qa",
        json={"question": "What does legitimate interest mean in cookie banners?"},
    )
    assert res_general.status_code == 200
    body = res_general.json()
    assert body["risk_context_used"] is False
    assert "Legitimate Interest" in body["matched_topics"]
    assert len(body["suggested_actions"]) >= 1

    # Context-aware with policy_text
    res_policy = client.post(
        "/api/qa",
        json={
            "question": "Is this policy risky for AI training?",
            "policy_text": "We may use your content to train our AI models and sell your personal data.",
        },
    )
    assert res_policy.status_code == 200
    policy_body = res_policy.json()
    assert policy_body["risk_context_used"] is True
    assert "AI" in policy_body["answer"]

    # Context-aware with scan_id
    scan_res = client.post(
        "/api/analyze",
        json={
            "url": "https://qa.example.com",
            "text": "We use cross-site tracking and targeted advertising.",
            "save_to_history": True,
        },
    )
    scan_id = scan_res.json()["scan_id"]
    res_scan = client.post(
        "/api/qa",
        json={"question": "What should I do on this site?", "scan_id": scan_id},
    )
    assert res_scan.status_code == 200
    assert res_scan.json()["risk_context_used"] is True
    assert "qa.example.com" in res_scan.json()["answer"]

    # Missing scan_id -> 404
    res_missing = client.post(
        "/api/qa",
        json={"question": "What happened?", "scan_id": 99999},
    )
    assert res_missing.status_code == 404
    assert "scan_id=99999" in res_missing.json()["detail"]

    # Blank question -> 422 with clear error message
    res_invalid = client.post("/api/qa", json={"question": "   "})
    assert res_invalid.status_code == 422
    assert res_invalid.json()["error"] == "Validation Error"
    assert "validation" in res_invalid.json()["message"].lower()


def test_clear_history_endpoint(client: TestClient):
    client.post(
        "/api/analyze",
        json={"url": "https://a.example", "text": "sell your personal data", "save_to_history": True},
    )
    client.post(
        "/api/analyze",
        json={"url": "https://b.example", "text": "strictly necessary cookies", "save_to_history": True},
    )
    clear_res = client.delete("/api/history")
    assert clear_res.status_code == 200
    assert clear_res.json()["deleted_count"] == 2
    assert client.get("/api/history").json()["count"] == 0


def test_agent_run_persists_completed_scan_and_history_pagination_and_detail(client: TestClient):
    scan_ids = []
    for idx in range(3):
        res = client.post(
            "/api/agent/run",
            json={
                "url": f"https://site-{idx}.example.com/",
                "page_title": f"Site {idx}",
                "observed_text": (
                    "We share booking details with third-party hosting vendors to operate our service. "
                    "We collect your location data to find nearby boarding points."
                ),
                "signals": {"consent_banner_detected": False, "has_privacy_policy_link": True},
                "banner_action_available": "none",
                "skip_policy_fetch": True,
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert isinstance(body["scan_id"], int)
        scan_ids.append(body["scan_id"])

    # Page 1 (newest first)
    p1 = client.get("/api/history?limit=2&offset=0")
    assert p1.status_code == 200
    b1 = p1.json()
    assert b1["count"] == 2
    assert b1["total"] == 3
    assert b1["limit"] == 2
    assert b1["offset"] == 0
    assert b1["has_more"] is True
    assert [i["id"] for i in b1["items"]] == [scan_ids[2], scan_ids[1]]

    # Page 2
    p2 = client.get("/api/history?limit=2&offset=2")
    assert p2.status_code == 200
    b2 = p2.json()
    assert b2["count"] == 1
    assert b2["total"] == 3
    assert b2["has_more"] is False
    assert [i["id"] for i in b2["items"]] == [scan_ids[0]]

    # Detail endpoint returns complete saved scan JSON
    detail = client.get(f"/api/history/{scan_ids[2]}")
    assert detail.status_code == 200
    d = detail.json()
    assert d["page_title"] == "Site 2"
    assert d["coverage_percent"] == 40.0
    assert d["assessed_risk_score"] == 100
    assert d["confidence_level"] == "medium"
    assert d["scorecard_level"] == "MEDIUM RISK"
    assert d["scorecard_color"] == "yellow"
    assert d["result_json"] is not None
    dims = {x["dimension"]: x for x in d["result_json"]["privacy_score"]["dimensions"]}
    assert "Service-provider processing" in dims["third_party_sharing"]["sub_categories"]
    assert "Functional location usage" in dims["location_collection"]["sub_categories"]
    assert d["result_json"]["privacy_score"]["dimensions"][0]["recommendation"]

    # Missing detail -> 404
    assert client.get("/api/history/99999").status_code == 404

    # Delete specific scan and confirm 404 afterward
    del_res = client.delete(f"/api/history/{scan_ids[2]}")
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] is True
    assert client.get(f"/api/history/{scan_ids[2]}").status_code == 404


def test_agent_run_does_not_persist_failed_or_unassessed_scans(client: TestClient):
    # Unassessed 0% scan
    zero_res = client.post(
        "/api/agent/run",
        json={
            "url": "https://empty-policy.example.com/",
            "page_title": "Empty",
            "observed_text": "Welcome to our homepage.",
            "signals": {"consent_banner_detected": False},
            "banner_action_available": "none",
            "skip_policy_fetch": True,
        },
    )
    assert zero_res.status_code == 200
    assert zero_res.json()["scan_id"] is None
    assert client.get("/api/history").json()["total"] == 0


def test_init_db_migrates_legacy_scans_table_preserving_records(tmp_path):
    import sqlite3
    from backend import database

    legacy_db = tmp_path / "legacy.db"
    with sqlite3.connect(str(legacy_db)) as conn:
        conn.execute(
            """
            CREATE TABLE scans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                url TEXT NOT NULL,
                domain TEXT NOT NULL,
                page_title TEXT DEFAULT '',
                risk_score INTEGER NOT NULL,
                risk_level TEXT NOT NULL,
                findings_json TEXT NOT NULL,
                signals_json TEXT NOT NULL,
                summary TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            INSERT INTO scans (url, domain, page_title, risk_score, risk_level, findings_json, signals_json, summary, created_at)
            VALUES ('https://legacy.example', 'legacy.example', 'Legacy', 20, 'Low', '[]', '{}', 'Old scan', '2026-01-01T00:00:00+00:00')
            """
        )
        conn.commit()

    database.init_db(db_path=legacy_db)
    items = database.get_history(db_path=legacy_db)
    assert len(items) == 1
    assert items[0]["domain"] == "legacy.example"
    assert items[0]["risk_score"] == 20
    assert items[0]["coverage_percent"] is None
    assert items[0]["result_json"] is None
