"""Automated 20-policy parameterized end-to-end consistency & quality tests."""

from __future__ import annotations

import json

import httpx
import pytest

from backend import database
from backend.agent import run_agent_workflow
from backend.extractor import extract_readable_policy
from backend.models import AgentRunRequest, PageSignals
from backend.multilingual import explain_policy_multilingual
from backend.policy_qa import answer_from_policy
from backend.scoring import score_privacy_policy


POLICY_CASES = [
    ("site_01_clean", "We do not sell your personal data. We do not use personalized ads. Logs are deleted within 30 days.", 0, "Low"),
    ("site_02_ads_only", "We use targeted advertising and retargeting cookies on our site.", 25, "Medium"),
    ("site_03_sharing_only", "We may sell your personal data to third-party advertisers.", 25, "Medium"),
    ("site_04_location_only", "We collect precise GPS location while you use the app.", 15, "Low"),
    ("site_05_biometric", "We collect biometric identifiers and facial recognition data.", 20, "Low"),
    ("site_06_retention", "We retain your personal data for as long as we deem necessary.", 15, "Low"),
    ("site_07_ads_sharing", "We use personalized advertising and share data with marketing partners.", 50, "High"),
    ("site_08_full_risk", "We use targeted advertising, sell your personal data to advertisers, collect biometric data and precise GPS location, and retain data indefinitely.", 100, "Critical"),
    ("site_09_health_gps", "We process health information and real-time location data.", 35, "Medium"),
    ("site_10_affiliates", "We share information with affiliates and retain records indefinitely.", 40, "Medium"),
    ("site_11_safe_location", "We do not collect precise location. We use cross-site tracking.", 25, "Medium"),
    ("site_12_safe_all", "We do not use personalized advertising. We never sell your personal data. We do not collect sensitive data. We do not collect precise location. Data is retained for 60 days.", 0, "Low"),
    ("site_13_financial", "We collect financial account details and share them with third-party partners.", 45, "Medium"),
    ("site_14_voiceprint", "We store voiceprint data and retain it even after account closed.", 35, "Medium"),
    ("site_15_cross_site", "We use cross-site tracking and collect precise geolocation.", 40, "Medium"),
    ("site_16_brokers", "We monetize your data with data brokers and use behavioral profiling.", 50, "High"),
    ("site_17_unknown_only", "Welcome to our service. Contact support@example.com for questions.", 0, "Low"),
    ("site_18_unlimited_retention", "We keep your data for an unlimited period and use ad targeting.", 40, "Medium"),
    ("site_19_genetic", "We analyze genetic data and share with business partners.", 45, "Medium"),
    ("site_20_high_combo", "We use personalized ads, share with advertisers, and collect precise location.", 65, "High"),
]


@pytest.mark.parametrize("name,policy_text,expected_score,expected_level", POLICY_CASES)
def test_20_policy_score_consistency_and_evidence(
    name: str, policy_text: str, expected_score: int, expected_level: str
):
    html = f"<html><body><nav>Menu</nav><main><h1>{name}</h1><p>{policy_text}</p></main></body></html>"
    extracted = extract_readable_policy(html, f"https://{name}.example/privacy")
    assert extracted["success"] is True
    assert "Menu" not in extracted["readable_text"]

    s1 = score_privacy_policy(extracted["readable_text"])
    s2 = score_privacy_policy(extracted["readable_text"])
    assert s1.model_dump() == s2.model_dump()
    assert s1.risk_score == expected_score
    assert s1.risk_level == expected_level
    assert s1.is_legal_verdict is False

    for dim in s1.dimensions:
        if dim.status == "detected":
            assert len(dim.evidence) >= 1


def test_tamil_and_tanglish_explanations_contract():
    excerpt = "We may share your data with advertisers, and you must verify your email to opt out."

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "message": {
                    "content": json.dumps(
                        {
                            "explanations": {
                                "tamil": "நிறுவனம் உங்கள் தரவை விளம்பரதாரர்களுடன் பகிரலாம்; விலக உங்கள் மின்னஞ்சலை கட்டாயம் உறுதிப்படுத்த வேண்டும்.",
                                "tanglish": "Company unga data-va advertisers kooda share pannalaam, opt out panna email-a kandippa verify pannanum.",
                            }
                        }
                    )
                }
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as mock_client:
        res = explain_policy_multilingual(excerpt, languages=["tamil", "tanglish"], client=mock_client)

    assert res.success is True
    assert res.original_excerpt == excerpt
    assert [e.language for e in res.explanations] == ["tamil", "tanglish"]


def test_end_to_end_qa_and_agent_usability(tmp_path, monkeypatch):
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(tmp_path / "e2e.db"))
    database.init_db()
    policy = "## Retention\nWe retain your logs for 90 days.\n## Sharing\nWe never sell your personal data."
    qa_hit = answer_from_policy("How long do you retain logs?", policy_text=policy, use_llm=False)
    assert qa_hit.answered_from_policy is True
    assert "90 days" in qa_hit.supporting_excerpt

    qa_miss = answer_from_policy("Do you collect DNA?", policy_text=policy, use_llm=False)
    assert qa_miss.answered_from_policy is False
    assert qa_miss.answer == "Not specified in the policy"

    agent_res = run_agent_workflow(
        AgentRunRequest(
            url="https://usability.example.com/",
            observed_text=policy,
            signals=PageSignals(consent_banner_detected=True, has_privacy_policy_link=True),
            banner_action_available="manage_preferences",
            skip_policy_fetch=True,
        )
    )
    assert agent_res.recommendation.auto_executed is False
    assert agent_res.recommendation.requires_explicit_approval is True
