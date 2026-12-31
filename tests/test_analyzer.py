"""Unit tests for the ConsentGuard AI risk analysis engine."""

from backend.analyzer import analyze_consent, classify_risk_level, extract_domain
from backend.models import AnalyzeRequest, PageSignals


def test_extract_domain_variants():
    assert extract_domain("https://sub.example.com/privacy") == "sub.example.com"
    assert extract_domain("example.org/terms") == "example.org"


def test_classify_risk_level_thresholds():
    assert classify_risk_level(0) == "Low"
    assert classify_risk_level(24) == "Low"
    assert classify_risk_level(25) == "Medium"
    assert classify_risk_level(49) == "Medium"
    assert classify_risk_level(50) == "High"
    assert classify_risk_level(74) == "High"
    assert classify_risk_level(75) == "Critical"
    assert classify_risk_level(100) == "Critical"


def test_low_risk_clean_notice():
    req = AnalyzeRequest(
        url="https://clean-site.example",
        page_title="Clean Site",
        text="We only use strictly necessary session cookies to keep you logged in.",
        signals=PageSignals(
            prechecked_boxes=0,
            missing_reject_all=False,
            forced_overlay=False,
            third_party_scripts_count=1,
            has_privacy_policy_link=True,
            consent_banner_detected=True,
        ),
    )
    res = analyze_consent(req)
    assert res.risk_score == 0
    assert res.risk_level == "Low"
    assert res.findings == []
    assert len(res.recommendations) == 1


def test_high_risk_text_and_dark_patterns():
    req = AnalyzeRequest(
        url="https://tracker.example.com/landing",
        page_title="Tracker Site",
        text=(
            "By continuing to browse, you agree that we may sell your personal data "
            "to third-party advertising partners for cross-site tracking and train our AI models."
        ),
        signals=PageSignals(
            prechecked_boxes=2,
            missing_reject_all=True,
            forced_overlay=True,
            third_party_scripts_count=30,
            has_privacy_policy_link=False,
            consent_banner_detected=True,
        ),
    )
    res = analyze_consent(req)
    assert res.risk_score == 100
    assert res.risk_level == "Critical"
    finding_ids = {f.id for f in res.findings}
    assert "third_party_selling" in finding_ids
    assert "cross_site_tracking" in finding_ids
    assert "ai_training_usage" in finding_ids
    assert "dom_prechecked_boxes" in finding_ids
    assert "dom_missing_reject_all" in finding_ids
    assert "dom_forced_overlay" in finding_ids
    assert "dom_third_party_scripts" in finding_ids
    assert "dom_missing_privacy_link" in finding_ids


def test_partner_sharing_separated_from_selling_and_negations_respected():
    partner_res = analyze_consent(
        AnalyzeRequest(
            url="https://partner.example.com",
            text="We share your information with advertising and marketing partners.",
        )
    )
    partner_ids = {f.id for f in partner_res.findings}
    assert "advertising_partner_sharing" in partner_ids
    assert "third_party_selling" not in partner_ids

    clean_res = analyze_consent(
        AnalyzeRequest(
            url="https://non-selling.example.com",
            text=(
                "We never sell your personal data to data brokers. "
                "We do not share your personal information with third-party advertisers. "
                "We train our support staff carefully. Our subscription models are transparent."
            ),
        )
    )
    clean_ids = {f.id for f in clean_res.findings}
    assert "third_party_selling" not in clean_ids
    assert "advertising_partner_sharing" not in clean_ids
    assert "ai_training_usage" not in clean_ids
