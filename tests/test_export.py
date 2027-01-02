"""Unit and API tests for Phase 4.4 – Exportable Privacy Reports (PDF & CSV)."""

from __future__ import annotations

import csv
import io
import re
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import database
from backend.exporter import (
    CSV_COLUMNS,
    build_export_filename,
    build_report_data,
    generate_csv_report,
    generate_pdf_report,
)
from backend.main import app


def _sample_full_scan() -> dict[str, Any]:
    return {
        "id": 42,
        "url": "https://www.redbus.in/",
        "domain": "www.redbus.in",
        "page_title": "redBus — Online Bus Tickets",
        "risk_score": 40,
        "risk_level": "Medium",
        "scorecard_level": "MEDIUM RISK",
        "scorecard_color": "yellow",
        "assessed_risk_score": 67,
        "coverage_percent": 60.0,
        "confidence_level": "medium",
        "score_source": "privacy_policy",
        "summary": "Prototype estimate: 40/100 (MEDIUM RISK (Yellow)).",
        "created_at": "2027-01-02T10:30:00+00:00",
        "findings": [],
        "signals": {
            "prechecked_boxes": 0,
            "missing_reject_all": False,
            "hidden_settings": False,
            "forced_overlay": False,
            "third_party_scripts_count": 6,
            "has_privacy_policy_link": True,
            "consent_banner_detected": False,
        },
        "result_json": {
            "url": "https://www.redbus.in/",
            "domain": "www.redbus.in",
            "observed_behaviour": {
                "url": "https://www.redbus.in/",
                "consent_banner_detected": False,
                "prechecked_boxes": 0,
                "missing_reject_all": False,
                "hidden_settings": False,
                "forced_overlay": False,
                "third_party_scripts_count": 6,
                "has_privacy_policy_link": True,
                "banner_action_available": "none",
            },
            "policy_statements": {
                "policy_extracted": True,
                "policy_url": "https://www.redbus.in/info/privacypolicy",
                "policy_findings": [],
                "extraction_error": None,
            },
            "separation_note": "Policy statements and observed behaviour are reported separately.",
            "privacy_score": {
                "risk_score": 40,
                "risk_level": "Medium",
                "scorecard_level": "MEDIUM RISK",
                "scorecard_color": "yellow",
                "assessed_risk_score": 67,
                "coverage_percent": 60.0,
                "confidence_level": "medium",
                "score_source": "privacy_policy",
                "conflict_count": 1,
                "summary": "Prototype estimate: 40/100 (MEDIUM RISK).",
                "disclaimer": "Prototype estimate only — not legal advice.",
                "dimensions": [
                    {
                        "dimension": "advertising_tracking",
                        "label": "Advertising Tracking",
                        "status": "unknown",
                        "has_conflict": False,
                        "weight": 25,
                        "points_awarded": 0,
                        "sub_categories": [],
                        "explanation": "No clear statement about advertising tracking.",
                        "evidence": [],
                        "risk_evidence": [],
                        "safe_evidence": [],
                        "recommendation": "Check ad settings manually to verify.",
                    },
                    {
                        "dimension": "third_party_sharing",
                        "label": "Third-Party Data Sharing",
                        "status": "detected",
                        "has_conflict": True,
                        "weight": 25,
                        "points_awarded": 25,
                        "sub_categories": ["Service-provider processing"],
                        "explanation": "Conflicting statements about sharing.",
                        "evidence": ["We share data with service providers.", "We never sell your data."],
                        "risk_evidence": ["We share data with service providers."],
                        "safe_evidence": ["We never sell your data."],
                        "recommendation": "Review partner controls carefully.",
                    },
                    {
                        "dimension": "sensitive_data_collection",
                        "label": "Sensitive Data Collection",
                        "status": "unknown",
                        "has_conflict": False,
                        "weight": 20,
                        "points_awarded": 0,
                        "sub_categories": [],
                        "explanation": "Not mentioned in policy.",
                        "evidence": [],
                        "risk_evidence": [],
                        "safe_evidence": [],
                        "recommendation": "Verify before entering sensitive info.",
                    },
                    {
                        "dimension": "location_collection",
                        "label": "Location Collection",
                        "status": "detected",
                        "has_conflict": False,
                        "weight": 15,
                        "points_awarded": 15,
                        "sub_categories": ["Functional location usage"],
                        "explanation": "Location used to find boarding points.",
                        "evidence": ["We collect location data to find nearby boarding points (GPS)."],
                        "risk_evidence": ["We collect location data to find nearby boarding points (GPS)."],
                        "safe_evidence": [],
                        "recommendation": "Allow location only when needed.",
                    },
                    {
                        "dimension": "unclear_retention",
                        "label": "Unclear Data Retention",
                        "status": "absent_disclosed",
                        "has_conflict": False,
                        "weight": 15,
                        "points_awarded": 0,
                        "sub_categories": [],
                        "explanation": "Retention timeframe stated.",
                        "evidence": ["Logs are deleted within 30 days."],
                        "risk_evidence": [],
                        "safe_evidence": ["Logs are deleted within 30 days."],
                        "recommendation": "Retention period is stated.",
                    },
                ],
            },
            "recommendation": {
                "recommended_action": "no_banner_detected",
                "reason": "No cookie consent banner was identified during this scan.",
                "manual_guidance": "Review privacy controls in the website footer.",
            },
        },
    }


def _save_to_db(db_path: str, scan: dict[str, Any]) -> int:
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
    db_file = str(tmp_path / "export_test.db")
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", db_file)
    database.init_db(db_file)
    with TestClient(app) as client:
        yield client, db_file


def test_pdf_report_structure_and_required_content():
    pdf_bytes = generate_pdf_report(_sample_full_scan())
    assert pdf_bytes.startswith(b"%PDF-1.4\n")
    assert pdf_bytes.rstrip().endswith(b"%%EOF")
    assert b"xref\n" in pdf_bytes
    assert b"trailer\n" in pdf_bytes

    decoded = pdf_bytes.decode("latin-1")
    decoded_lower = decoded.lower()
    for expected in (
        "ConsentGuard AI",
        "Privacy Risk Scorecard Report",
        "www.redbus.in",
        "40 / 100",
        "67 / 100",
        "60%",
        "Medium",
        "MEDIUM RISK",
        "Advertising Tracking",
        "Third-Party Data Sharing",
        "Sensitive Data Collection",
        "Location Collection",
        "Unclear Data Retention",
        "CONFLICT - REVIEW",
        "Service-provider processing",
        "Functional location usage",
        "https://www.redbus.in/info/privacypolicy",
        "Observed Website Behaviour",
        "Third-party scripts loaded",
        "not legal advice",
        "Prototype estimate",
    ):
        assert expected.lower() in decoded_lower, f"Missing expected PDF text: {expected}"


def test_pdf_handles_long_evidence_pagination():
    scan = _sample_full_scan()
    long_excerpt = "We may process personal information across multiple partner networks " * 8
    for dim in scan["result_json"]["privacy_score"]["dimensions"]:
        dim["evidence"] = [long_excerpt, long_excerpt + " (second clause)", long_excerpt + " (third clause)"]
        dim["risk_evidence"] = dim["evidence"]
        dim["explanation"] = "Detailed explanation. " * 20

    pdf_bytes = generate_pdf_report(scan)
    decoded = pdf_bytes.decode("latin-1")
    count_match = re.search(r"/Count\s+(\d+)", decoded)
    assert count_match is not None
    page_count = int(count_match.group(1))
    assert page_count >= 2
    assert f"Page 1 of {page_count}" in decoded
    assert f"Page {page_count} of {page_count}" in decoded


def test_csv_report_structure_and_formula_injection_protection():
    scan = _sample_full_scan()
    scan["page_title"] = "=CMD|' /C calc'!A0"
    scan["result_json"]["privacy_score"]["dimensions"][0]["explanation"] = "+SUM(1,2) suspicious"

    csv_text = generate_csv_report(scan)
    rows = list(csv.DictReader(io.StringIO(csv_text)))
    assert list(rows[0].keys()) == CSV_COLUMNS
    assert len(rows) == 5
    assert all(r["record_type"] == "dimension" for r in rows)

    # Formula injection neutralized with leading apostrophe
    assert rows[0]["page_title"].startswith("'=")
    assert rows[0]["explanation"].startswith("'+")

    by_dim = {r["dimension"]: r for r in rows}
    assert by_dim["third_party_sharing"]["has_conflict"] == "true"
    assert "We share data with service providers." in by_dim["third_party_sharing"]["risk_evidence"]
    assert "We never sell your data." in by_dim["third_party_sharing"]["safe_evidence"]
    assert by_dim["location_collection"]["sub_categories"] == "Functional location usage"
    assert by_dim["unclear_retention"]["status"] == "absent_disclosed"
    assert by_dim["advertising_tracking"]["status"] == "unknown"


def test_legacy_scan_and_missing_data_without_fabrication():
    legacy_with_finding = {
        "id": 7,
        "url": "https://legacy.example/",
        "domain": "legacy.example",
        "page_title": "Legacy Site",
        "risk_score": 50,
        "risk_level": "High",
        "summary": "Legacy scan summary.",
        "created_at": "2026-10-01T00:00:00+00:00",
        "findings": [
            {
                "id": "f1",
                "category": "Data Sharing",
                "title": "Legacy Sharing Clause",
                "severity": "high",
                "weight": 25,
                "description": "Shares data with partners.",
                "recommendation": "Review settings.",
                "evidence": "We share data with partners.",
            }
        ],
        "signals": {},
        "result_json": None,
    }
    pdf_bytes = generate_pdf_report(legacy_with_finding)
    decoded = pdf_bytes.decode("latin-1")
    assert "NOT fabricated" in decoded
    assert "Legacy Sharing Clause" in decoded

    csv_rows = list(csv.DictReader(io.StringIO(generate_csv_report(legacy_with_finding))))
    assert len(csv_rows) == 1
    assert csv_rows[0]["record_type"] == "legacy_finding"
    assert csv_rows[0]["dimension"] == ""

    # Legacy scan with no findings either
    empty_legacy = {**legacy_with_finding, "findings": []}
    empty_rows = list(csv.DictReader(io.StringIO(generate_csv_report(empty_legacy))))
    assert len(empty_rows) == 1
    assert empty_rows[0]["record_type"] == "legacy_summary"
    assert empty_rows[0]["status"] == "unavailable"


def test_sanitization_excludes_raw_html_and_unsafe_urls():
    scan = _sample_full_scan()
    scan["url"] = "javascript:alert(1)"
    scan["result_json"]["policy_statements"]["policy_url"] = "javascript:evil()"
    scan["page_html"] = "<html><body>SECRET_RAW_HTML_TOKEN</body></html>"
    scan["result_json"]["page_html"] = "<html><body>INNER_RAW_HTML_TOKEN</body></html>"

    report = build_report_data(scan)
    assert report["url"] == ""
    assert report["policy_url"] == ""

    pdf_bytes = generate_pdf_report(scan)
    assert b"SECRET_RAW_HTML_TOKEN" not in pdf_bytes
    assert b"INNER_RAW_HTML_TOKEN" not in pdf_bytes
    assert b"javascript:" not in pdf_bytes

    csv_text = generate_csv_report(scan)
    assert "SECRET_RAW_HTML_TOKEN" not in csv_text
    assert "javascript:" not in csv_text


def test_build_export_filename_sanitizes_headers():
    name = build_export_filename({"id": 9, "domain": 'www.bad\r\n/domain..com"'}, "pdf")
    assert "\r" not in name and "\n" not in name and "/" not in name and '"' not in name
    assert name.startswith("consentguard-") and name.endswith("-scan-9.pdf")


def test_api_export_pdf_and_csv_endpoints_and_errors(test_client):
    client, db_file = test_client
    scan_id = _save_to_db(db_file, _sample_full_scan())

    # PDF export
    r_pdf = client.get(f"/api/history/{scan_id}/export/pdf")
    assert r_pdf.status_code == 200
    assert r_pdf.headers["content-type"] == "application/pdf"
    assert r_pdf.headers["x-content-type-options"] == "nosniff"
    assert f"scan-{scan_id}.pdf" in r_pdf.headers["content-disposition"]
    assert r_pdf.content.startswith(b"%PDF-1.4\n")

    # CSV export
    r_csv = client.get(f"/api/history/{scan_id}/export/csv")
    assert r_csv.status_code == 200
    assert "text/csv" in r_csv.headers["content-type"]
    assert r_csv.headers["x-content-type-options"] == "nosniff"
    assert f"scan-{scan_id}.csv" in r_csv.headers["content-disposition"]
    rows = list(csv.DictReader(io.StringIO(r_csv.text)))
    assert len(rows) == 5

    # Missing IDs -> 404
    assert client.get("/api/history/99999/export/pdf").status_code == 404
    assert client.get("/api/history/99999/export/csv").status_code == 404

    # Invalid ID -> 422
    assert client.get("/api/history/not-a-number/export/pdf").status_code == 422
    assert client.get("/api/history/not-a-number/export/csv").status_code == 422

    # Existing history detail endpoint still works
    r_detail = client.get(f"/api/history/{scan_id}")
    assert r_detail.status_code == 200
    assert r_detail.json()["id"] == scan_id
