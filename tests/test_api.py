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
