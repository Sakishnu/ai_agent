"""Tests for the 6-step ConsentGuard AI agent workflow and user preferences."""

from __future__ import annotations

import httpx
from fastapi.testclient import TestClient

from backend import database
from backend.agent import run_agent_workflow
from backend.main import app
from backend.models import AgentRunRequest, PageSignals


def test_agent_workflow_separates_policy_and_observed_behaviour_never_accuses_lying(
    tmp_path, monkeypatch
):
    db_file = tmp_path / "agent.db"
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(db_file))
    database.init_db()

    home_html = "<html><body><footer><a href='/privacy'>Privacy Policy</a></footer></body></html>"
    policy_html = (
        "<html><body><main>"
        "<h1>Privacy Policy</h1>"
        "<p>We never sell your personal data. We do not use personalized ads. "
        "We do not collect sensitive data. We do not collect precise location. "
        "Logs are deleted within 30 days.</p>"
        "</main></body></html>"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/":
            return httpx.Response(200, text=home_html, headers={"content-type": "text/html"})
        if request.url.path == "/privacy":
            return httpx.Response(200, text=policy_html, headers={"content-type": "text/html"})
        return httpx.Response(404)

    req = AgentRunRequest(
        url="https://clean-policy.example.com/",
        page_title="Example",
        signals=PageSignals(
            consent_banner_detected=True,
            third_party_scripts_count=18,  # Observed third-party requests
            has_privacy_policy_link=True,
        ),
        banner_action_available="reject_all",
    )

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport, follow_redirects=True) as mock_client:
        res = run_agent_workflow(req, http_client=mock_client)

    assert res.policy_statements.policy_extracted is True
    assert res.policy_statements.policy_findings == []
    assert res.observed_behaviour.third_party_scripts_count == 18
    assert "does not prove" in res.separation_note.lower()
    assert "lying" not in res.separation_note.lower()
    assert res.privacy_score.risk_score == 0
    assert res.privacy_score.score_source == "privacy_policy"
    assert res.privacy_score.coverage_percent == 100.0
    assert res.privacy_score.confidence_level == "high"
    assert res.privacy_score.assessed_risk_score == 0
    assert res.privacy_score.scorecard_level == "LOW RISK"
    assert res.privacy_score.scorecard_color == "green"
    assert res.recommendation.requires_explicit_approval is True
    assert res.recommendation.auto_executed is False


def test_agent_workflow_recommends_reject_all_with_explicit_approval_when_risky(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(tmp_path / "agent2.db"))
    database.init_db()

    policy_html = (
        "<html><body><main><h1>Privacy</h1>"
        "<p>We sell your personal data to third-party advertisers and use cross-site tracking.</p>"
        "</main></body></html>"
    )

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=policy_html, headers={"content-type": "text/html"})

    req = AgentRunRequest(
        url="https://ads.example.com/",
        privacy_policy_url="https://ads.example.com/privacy",
        signals=PageSignals(consent_banner_detected=True, has_privacy_policy_link=True),
        banner_action_available="reject_all",
    )

    with httpx.Client(transport=httpx.MockTransport(handler)) as mock_client:
        res = run_agent_workflow(req, http_client=mock_client)

    assert res.privacy_score.risk_score >= 50
    assert res.recommendation.recommended_action == "reject_all"
    assert res.recommendation.requires_explicit_approval is True
    assert res.recommendation.auto_executed is False
    assert res.recommendation.can_auto_execute_on_approval is True


def test_agent_workflow_asks_user_to_act_manually_when_banner_unreliable(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(tmp_path / "agent3.db"))
    database.init_db()

    req = AgentRunRequest(
        url="https://darkpattern.example.com/",
        observed_text="By continuing to browse you agree to targeted advertising.",
        signals=PageSignals(
            consent_banner_detected=True,
            missing_reject_all=True,
            forced_overlay=True,
        ),
        banner_action_available="accept_only",
        skip_policy_fetch=True,
    )
    res = run_agent_workflow(req)

    assert res.recommendation.recommended_action == "manual_action_required"
    assert res.privacy_score.score_source == "observed_text_fallback"
    assert res.recommendation.can_auto_execute_on_approval is False
    assert res.recommendation.auto_executed is False
    assert "manually" in res.recommendation.reason.lower()


def test_agent_workflow_reports_no_banner_detected_separately(tmp_path, monkeypatch):
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(tmp_path / "agent_nobanner.db"))
    database.init_db()

    req = AgentRunRequest(
        url="https://nobanner.example.com/",
        observed_text="We use targeted advertising and share data with marketing partners.",
        signals=PageSignals(consent_banner_detected=False, has_privacy_policy_link=True),
        banner_action_available="none",
        skip_policy_fetch=True,
    )
    res = run_agent_workflow(req)

    assert res.recommendation.recommended_action == "no_banner_detected"
    assert res.recommendation.can_auto_execute_on_approval is False
    assert res.recommendation.auto_executed is False
    assert "no cookie consent banner was identified during this scan" in res.recommendation.reason.lower()
    assert "does not confirm tracking is absent" in res.recommendation.reason.lower()
    assert "cannot be handled reliably" not in res.recommendation.reason.lower()

    clean_req = AgentRunRequest(
        url="https://clean-nobanner.example.com/",
        observed_text=(
            "We never sell your personal data. We do not use personalized ads. "
            "We do not collect sensitive data. We do not collect precise location. "
            "Logs are deleted within 30 days."
        ),
        signals=PageSignals(consent_banner_detected=False, has_privacy_policy_link=True),
        banner_action_available="none",
        skip_policy_fetch=True,
    )
    clean_res = run_agent_workflow(clean_req)
    assert clean_res.recommendation.recommended_action == "no_banner_detected"
    assert "no cookie consent banner was identified during this scan" in clean_res.recommendation.reason.lower()
    assert "does not prove tracking is absent" in clean_res.recommendation.reason.lower()


def test_agent_workflow_separates_website_url_and_policy_url(tmp_path, monkeypatch):
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(tmp_path / "agent_urls.db"))
    database.init_db()

    home_html = (
        "<html><body><footer><a href='/info/privacypolicy'>Privacy Policy</a></footer></body></html>"
    )
    policy_html = (
        "<html><body><main><h1>Privacy Policy</h1>"
        "<p>We share your booking details with third-party service providers to operate our service. "
        "We collect your location data to find nearby boarding points.</p></main></body></html>"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/":
            return httpx.Response(200, text=home_html, headers={"content-type": "text/html"})
        if request.url.path == "/info/privacypolicy":
            return httpx.Response(200, text=policy_html, headers={"content-type": "text/html"})
        return httpx.Response(404)

    req = AgentRunRequest(
        url="https://www.redbus.in/",
        signals=PageSignals(consent_banner_detected=False, has_privacy_policy_link=True),
        banner_action_available="none",
    )
    with httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True) as mock_client:
        res = run_agent_workflow(req, http_client=mock_client)

    assert res.observed_behaviour.url == "https://www.redbus.in/"
    assert res.policy_statements.policy_extracted is True
    assert res.policy_statements.policy_url == "https://www.redbus.in/info/privacypolicy"
    assert res.privacy_score.score_source == "privacy_policy"


def test_api_preferences_and_agent_run_endpoints(tmp_path, monkeypatch):
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(tmp_path / "agent_api.db"))
    with TestClient(app) as client:
        # Update preferences
        put_res = client.put(
            "/api/preferences",
            json={
                "risk_tolerance": "strict",
                "reject_non_essential_by_default": True,
                "block_third_party_sharing": True,
                "block_location_tracking": True,
                "require_explicit_approval": True,
            },
        )
        assert put_res.status_code == 200
        assert put_res.json()["risk_tolerance"] == "strict"

        get_res = client.get("/api/preferences")
        assert get_res.status_code == 200
        assert get_res.json()["risk_tolerance"] == "strict"

        # Run agent workflow via API
        run_res = client.post(
            "/api/agent/run",
            json={
                "url": "https://api-test.example.com/",
                "observed_text": "We collect precise GPS location.",
                "signals": {"consent_banner_detected": True},
                "banner_action_available": "reject_all",
                "skip_policy_fetch": True,
            },
        )
        assert run_res.status_code == 200
        body = run_res.json()
        assert body["preferences_checked"]["risk_tolerance"] == "strict"
        assert body["recommendation"]["recommended_action"] == "reject_all"
        assert body["recommendation"]["auto_executed"] is False
