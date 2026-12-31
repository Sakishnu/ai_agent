"""Tests for the deterministic 0-100 privacy risk scoring engine."""

from __future__ import annotations

from fastapi.testclient import TestClient

from backend.main import app
from backend.models import RiskWeights
from backend.scoring import (
    classify_scorecard_level,
    load_scoring_weights,
    score_privacy_policy,
)


def test_deterministic_repeated_runs_match():
    text = (
        "We use targeted advertising and share your personal data with marketing partners. "
        "We also collect precise GPS location and retain records indefinitely."
    )
    first = score_privacy_policy(text)
    second = score_privacy_policy(text)
    assert first.model_dump() == second.model_dump()


def test_all_five_dimensions_detected_with_evidence_and_disclaimer():
    text = (
        "We serve personalized ads using cross-site tracking. "
        "We may sell your personal data to third-party advertisers. "
        "We collect biometric data and health information, as well as your precise GPS location. "
        "We retain your data for as long as we deem necessary."
    )
    res = score_privacy_policy(text)
    assert res.risk_score == 100
    assert res.risk_level == "Critical"
    assert res.score_label == "Prototype Estimate"
    assert res.is_legal_verdict is False
    assert "not a legal compliance verdict" in res.disclaimer.lower()
    assert res.unknown_count == 0
    for dim in res.dimensions:
        assert dim.status == "detected"
        assert dim.points_awarded == dim.weight
        assert len(dim.evidence) >= 1


def test_missing_information_marked_unknown_not_safe_or_risky():
    text = "We use targeted advertising on our website."
    res = score_privacy_policy(text)
    by_key = {d.dimension: d for d in res.dimensions}

    assert by_key["advertising_tracking"].status == "detected"
    assert res.risk_score == 25
    assert res.unknown_count == 4
    for missing_key in (
        "third_party_sharing",
        "sensitive_data_collection",
        "location_collection",
        "unclear_retention",
    ):
        assert by_key[missing_key].status == "unknown"
        assert by_key[missing_key].points_awarded == 0
        assert "not treated as safe or risky" in by_key[missing_key].explanation.lower()


def test_explicit_safe_disclosures_marked_absent_disclosed():
    text = (
        "We do not use personalized advertising. "
        "We never sell your personal data. "
        "We do not collect sensitive data. "
        "We do not collect precise location. "
        "All logs are automatically deleted after 30 days."
    )
    res = score_privacy_policy(text)
    assert res.risk_score == 0
    assert res.unknown_count == 0
    for dim in res.dimensions:
        assert dim.status == "absent_disclosed"
        assert dim.points_awarded == 0
        assert len(dim.evidence) >= 1


def test_configurable_weights_change_normalized_score():
    text = "We collect precise GPS location for delivery routing."
    # Default: location=15 out of 100 -> 15
    default_res = score_privacy_policy(text)
    assert default_res.risk_score == 15

    # Custom weights: location=60, everything else=10 (total=100) -> 60
    custom_weights = RiskWeights(
        advertising_tracking=10,
        third_party_sharing=10,
        sensitive_data_collection=10,
        location_collection=60,
        unclear_retention=10,
    )
    custom_res = score_privacy_policy(text, weights=custom_weights)
    assert custom_res.risk_score == 60
    assert custom_res.risk_level == "High"


def test_api_score_endpoint(tmp_path, monkeypatch):
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(tmp_path / "test.db"))
    with TestClient(app) as client:
        res = client.post(
            "/api/score",
            json={
                "text": "We share data with data brokers and retain it indefinitely.",
                "weights": {
                    "advertising_tracking": 20,
                    "third_party_sharing": 40,
                    "sensitive_data_collection": 10,
                    "location_collection": 10,
                    "unclear_retention": 20,
                },
            },
        )
    assert res.status_code == 200
    body = res.json()
    assert body["risk_score"] == 60
    assert body["score_label"] == "Prototype Estimate"
    assert body["is_legal_verdict"] is False
    assert body["unknown_count"] == 3
    assert body["scorecard_level"] == "MEDIUM RISK"
    assert body["scorecard_color"] == "yellow"
    assert body["scorecard_label"] == "MEDIUM RISK (Yellow)"
    assert body["assessed_risk_score"] == 100
    assert body["coverage_percent"] == 40.0
    assert body["confidence_level"] == "medium"
    assert body["score_source"] == "manual_text"
    assert body["scoring_version"] == "2.0.0"
    assert body["conflict_count"] == 0


def test_empty_and_whitespace_policy_returns_insufficient_data():
    for raw in ("", "   \n\t  "):
        res = score_privacy_policy(raw)
        assert res.risk_score == 0
        assert res.risk_level == "Low"
        assert res.scorecard_level == "LOW RISK"
        assert res.scorecard_color == "green"
        assert res.assessed_risk_score is None
        assert res.assessed_weight == 0
        assert res.coverage_percent == 0.0
        assert res.confidence_level == "insufficient_data"
        assert res.unknown_count == 5
        assert res.detected_count == 0
        assert res.disclosed_count == 0
        assert "not evidence of safety" in res.summary.lower()
        for dim in res.dimensions:
            assert dim.status == "unknown"
            assert "not treated as safe or risky" in dim.explanation.lower()
            assert dim.recommendation


def test_conflicting_statements_detected_with_both_evidence_lists():
    text = (
        "We do not sell your personal data, but we share your personal data with third-party advertisers. "
        "Data is retained for 30 days. "
        "We may keep your data indefinitely."
    )
    res = score_privacy_policy(text)
    by_key = {d.dimension: d for d in res.dimensions}

    assert res.conflict_count == 2
    assert res.confidence_level == "medium"
    assert "do not prove deception" in res.summary.lower()

    sharing = by_key["third_party_sharing"]
    assert sharing.status == "detected"
    assert sharing.has_conflict is True
    assert sharing.points_awarded == sharing.weight
    assert len(sharing.risk_evidence) == 1
    assert len(sharing.safe_evidence) == 1
    assert sharing.matched_signal_count == 2
    assert len(sharing.evidence) == 1  # Same sentence deduplicated cleanly
    assert not sharing.evidence[0].endswith("....")
    assert "require user attention" in sharing.explanation.lower()
    assert "do not automatically indicate deception" in sharing.explanation.lower()

    retention = by_key["unclear_retention"]
    assert retention.status == "detected"
    assert retention.has_conflict is True
    assert retention.points_awarded == retention.weight
    assert len(retention.risk_evidence) == 1
    assert len(retention.safe_evidence) == 1
    assert len(retention.evidence) == 2  # Distinct sentences preserved separately
    assert "require user attention" in retention.explanation.lower()
    assert "do not automatically indicate deception" in retention.explanation.lower()


def test_three_colour_scorecard_boundaries():
    assert classify_scorecard_level(0) == ("LOW RISK", "green", "LOW RISK (Green)")
    assert classify_scorecard_level(30) == ("LOW RISK", "green", "LOW RISK (Green)")
    assert classify_scorecard_level(31) == ("MEDIUM RISK", "yellow", "MEDIUM RISK (Yellow)")
    assert classify_scorecard_level(60) == ("MEDIUM RISK", "yellow", "MEDIUM RISK (Yellow)")
    assert classify_scorecard_level(61) == ("HIGH RISK", "red", "HIGH RISK (Red)")
    assert classify_scorecard_level(100) == ("HIGH RISK", "red", "HIGH RISK (Red)")

    # Verify independent preservation of legacy risk_level vs scorecard_level
    med_res = score_privacy_policy("We use targeted advertising and retain records indefinitely.")
    assert med_res.risk_score == 40
    assert med_res.risk_level == "Medium"
    assert med_res.scorecard_level == "MEDIUM RISK"
    assert med_res.scorecard_color == "yellow"

    high_res = score_privacy_policy(
        "We use personalized ads, share with advertisers, and collect precise location."
    )
    assert high_res.risk_score == 65
    assert high_res.risk_level == "High"
    assert high_res.scorecard_level == "HIGH RISK"
    assert high_res.scorecard_color == "red"


def test_assessed_risk_score_distinguished_from_prototype_estimate():
    res = score_privacy_policy("We collect precise GPS location while you use the app.")
    assert res.risk_score == 15
    assert res.risk_level == "Low"
    assert res.scorecard_level == "LOW RISK"
    assert res.assessed_risk_score == 100
    assert res.assessed_weight == 15
    assert res.coverage_percent == 20.0
    assert res.confidence_level == "low"
    assert "prototype estimate: 15/100" in res.summary.lower()
    assert "assessed risk score: 100/100" in res.summary.lower()
    assert "not treated as safe" in res.summary.lower()


def test_negation_guard_prevents_false_positive_and_respects_sentence_boundaries():
    text = (
        "We do not use retargeting. "
        "We never disclose data to third parties. "
        "However, we collect precise GPS location."
    )
    res = score_privacy_policy(text)
    by_key = {d.dimension: d for d in res.dimensions}

    assert by_key["advertising_tracking"].status == "unknown"
    assert by_key["third_party_sharing"].status == "unknown"
    assert by_key["location_collection"].status == "detected"
    assert res.risk_score == 15


def test_sentence_bounded_regex_prevents_cross_sentence_false_positive():
    text = "We share tips with friends. Later we audit third-party libraries for security."
    res = score_privacy_policy(text)
    by_key = {d.dimension: d for d in res.dimensions}
    assert by_key["third_party_sharing"].status == "unknown"
    assert res.risk_score == 0


def test_zero_and_non_100_weights_and_invalid_weights_json(tmp_path):
    zero_weights = RiskWeights(
        advertising_tracking=0,
        third_party_sharing=0,
        sensitive_data_collection=0,
        location_collection=0,
        unclear_retention=0,
    )
    zero_res = score_privacy_policy("We use targeted advertising.", weights=zero_weights)
    assert zero_res.risk_score == 0
    assert zero_res.assessed_risk_score is None
    assert zero_res.total_weight == 0

    double_weights = RiskWeights(
        advertising_tracking=50,
        third_party_sharing=50,
        sensitive_data_collection=40,
        location_collection=30,
        unclear_retention=30,
    )
    non_100_res = score_privacy_policy(
        "We use targeted advertising and share data with advertisers.",
        weights=double_weights,
    )
    assert non_100_res.total_weight == 200
    assert non_100_res.earned_weight == 100
    assert non_100_res.risk_score == 50
    assert non_100_res.assessed_risk_score == 100

    bad_file = tmp_path / "bad_weights.json"
    bad_file.write_text("{not valid json", encoding="utf-8")
    try:
        load_scoring_weights(bad_file)
        assert False, "Expected ValueError for invalid weights JSON"
    except ValueError as exc:
        assert "Invalid scoring weights file" in str(exc)


def test_evidence_diversity_prefers_distinct_patterns():
    text = (
        "One uses targeted advertising. "
        "Two uses targeted advertising. "
        "Three uses targeted advertising. "
        "Four uses cross-site tracking."
    )
    res = score_privacy_policy(text)
    ads_dim = next(d for d in res.dimensions if d.dimension == "advertising_tracking")
    joined = " ".join(ads_dim.evidence).lower()
    assert "targeted advertising" in joined
    assert "cross-site tracking" in joined


def test_high_confidence_only_without_conflicts():
    clean_all = (
        "We do not use personalized advertising. "
        "We never sell your personal data. "
        "We do not collect sensitive data. "
        "We do not collect precise location. "
        "All logs are automatically deleted after 30 days."
    )
    res = score_privacy_policy(clean_all, score_source="privacy_policy")
    assert res.coverage_percent == 100.0
    assert res.confidence_level == "high"
    assert res.assessed_risk_score == 0
    assert res.score_source == "privacy_policy"

    with_conflict = clean_all + " We also use retargeting cookies."
    conflict_res = score_privacy_policy(with_conflict)
    assert conflict_res.coverage_percent == 100.0
    assert conflict_res.conflict_count == 1
    assert conflict_res.confidence_level == "medium"


def test_near_duplicate_evidence_removed_while_preserving_distinct_statements():
    text = (
        "We share your personal data with third-party advertisers for marketing campaigns. "
        "We share your personal data with third-party advertisers for marketing campaigns! "
        "We disclose account logs to business partners for payment processing."
    )
    res = score_privacy_policy(text)
    sharing = next(d for d in res.dimensions if d.dimension == "third_party_sharing")
    assert len(sharing.evidence) == 2
    joined = " ".join(sharing.evidence).lower()
    assert "marketing campaigns" in joined
    assert "payment processing" in joined


def test_third_party_sharing_subtypes_distinguished():
    sp_res = score_privacy_policy(
        "We share your information with third-party hosting and payment processor vendors."
    )
    sp_dim = next(d for d in sp_res.dimensions if d.dimension == "third_party_sharing")
    assert sp_dim.status == "detected"
    assert sp_dim.points_awarded == 25  # Weights preserved
    assert "Service-provider processing" in sp_dim.sub_categories
    assert "Selling or advertising sharing" not in sp_dim.sub_categories
    assert "not automatically the same as selling" in sp_dim.explanation.lower()

    reward_res = score_privacy_policy(
        "We share voucher details with third-party offer partners for reward fulfilment."
    )
    reward_dim = next(d for d in reward_res.dimensions if d.dimension == "third_party_sharing")
    assert "Reward fulfilment / stated purpose" in reward_dim.sub_categories
    assert "Selling or advertising sharing" not in reward_dim.sub_categories

    ad_res = score_privacy_policy(
        "We may sell your personal data to advertisers for ad targeting."
    )
    ad_dim = next(d for d in ad_res.dimensions if d.dimension == "third_party_sharing")
    assert "Selling or advertising sharing" in ad_dim.sub_categories


def test_location_collection_functional_vs_excessive():
    func_res = score_privacy_policy(
        "We collect your location data to find nearby boarding points and bus stops."
    )
    func_dim = next(d for d in func_res.dimensions if d.dimension == "location_collection")
    assert func_dim.status == "detected"
    assert func_dim.points_awarded == 15  # Weights preserved
    assert "Functional location usage" in func_dim.sub_categories
    assert "Continuous / background tracking" not in func_dim.sub_categories
    assert "not treated as malicious or excessive" in func_dim.explanation.lower()

    bg_res = score_privacy_policy(
        "We collect real-time location continuously in the background even when the app is closed."
    )
    bg_dim = next(d for d in bg_res.dimensions if d.dimension == "location_collection")
    assert "Continuous / background tracking" in bg_dim.sub_categories

    tp_res = score_privacy_policy(
        "We collect GPS location and share your location with third-party advertisers."
    )
    tp_dim = next(d for d in tp_res.dimensions if d.dimension == "location_collection")
    assert "Location sharing with third parties" in tp_dim.sub_categories


def test_service_provider_on_behalf_context_recognition():
    rb_res = score_privacy_policy(
        "Data shared with Example shall be processed where a third party engaged by Example "
        "may process the data on Example's behalf."
    )
    rb_dim = next(d for d in rb_res.dimensions if d.dimension == "third_party_sharing")
    assert rb_dim.status == "detected"
    assert rb_dim.points_awarded == 25
    assert "Service-provider processing" in rb_dim.sub_categories
    assert "Selling or advertising sharing" not in rb_dim.sub_categories

    engaged_res = score_privacy_policy(
        "We share order info with third-party partners engaged by Acme to process personal data."
    )
    engaged_dim = next(d for d in engaged_res.dimensions if d.dimension == "third_party_sharing")
    assert "Service-provider processing" in engaged_dim.sub_categories

    # Bare "on behalf" without data-processing context must NOT trigger Service-provider processing
    bare_res = score_privacy_policy(
        "We may share details with third-party partners when you submit a request on behalf of a friend."
    )
    bare_dim = next(d for d in bare_res.dimensions if d.dimension == "third_party_sharing")
    assert bare_dim.status == "detected"
    assert "Service-provider processing" not in bare_dim.sub_categories
    assert "General third-party / partner sharing" in bare_dim.sub_categories


def test_context_aware_recommendations_all_five_categories():
    # 1. Advertising tracking
    ad_res = score_privacy_policy("We use cross-site tracking and retargeting for personalized ads.")
    ad_dim = next(d for d in ad_res.dimensions if d.dimension == "advertising_tracking")
    assert "cross-site tracking" in ad_dim.recommendation.lower()
    assert "personalized or targeted advertising" in ad_dim.recommendation.lower()
    assert "advertising and cookie preferences" in ad_dim.recommendation.lower()

    # 2. Third-party sharing (service-provider only, reward only, ad/sale, and combined sp+reward)
    sp_res = score_privacy_policy("We share logs with third-party cloud hosting providers.")
    sp_dim = next(d for d in sp_res.dimensions if d.dimension == "third_party_sharing")
    assert "not the same as selling" in sp_dim.recommendation.lower()
    assert "do not sell" not in sp_dim.recommendation.lower()

    rw_res = score_privacy_policy("We share details with third-party offer partners for reward fulfilment.")
    rw_dim = next(d for d in rw_res.dimensions if d.dimension == "third_party_sharing")
    assert "reward partners" in rw_dim.recommendation.lower()
    assert "not the same as selling" not in rw_dim.recommendation.lower()

    combo_res = score_privacy_policy(
        "Data shared with Example may be processed where a third party engaged by Example "
        "may process the data on Example's behalf. "
        "When you win a reward, Example may share your data with a third party for reward fulfilment."
    )
    combo_dim = next(d for d in combo_res.dimensions if d.dimension == "third_party_sharing")
    assert "service providers" in combo_dim.recommendation.lower()
    assert "reward partners" in combo_dim.recommendation.lower()
    assert "do not sell" not in combo_dim.recommendation.lower()

    sale_res = score_privacy_policy("We sell your personal data to advertisers.")
    sale_dim = next(d for d in sale_res.dimensions if d.dimension == "third_party_sharing")
    assert "do not sell or share" in sale_dim.recommendation.lower()

    # 3. Sensitive data collection
    sens_res = score_privacy_policy("We collect biometric identifiers and health information.")
    sens_dim = next(d for d in sens_res.dimensions if d.dimension == "sensitive_data_collection")
    assert "biometric" in sens_dim.recommendation.lower()
    assert "health" in sens_dim.recommendation.lower()
    assert "strictly necessary" in sens_dim.recommendation.lower()

    # 4. Location collection (functional vs continuous/background)
    func_res = score_privacy_policy("We collect location data to find nearby boarding points.")
    func_dim = next(d for d in func_res.dimensions if d.dimension == "location_collection")
    assert "active features" in func_dim.recommendation.lower()
    assert "background tracking" not in func_dim.recommendation.lower()

    cont_res = score_privacy_policy("We collect GPS location continuously in the background.")
    cont_dim = next(d for d in cont_res.dimensions if d.dimension == "location_collection")
    assert "background tracking" in cont_dim.recommendation.lower()
    assert "while using the app" in cont_dim.recommendation.lower()

    # 5. Unclear data retention
    ret_res = score_privacy_policy("We retain your personal data indefinitely and even after account deleted.")
    ret_dim = next(d for d in ret_res.dimensions if d.dimension == "unclear_retention")
    assert "indefinitely" in ret_dim.recommendation.lower()
    assert "account deletion" in ret_dim.recommendation.lower()
    assert "deletion and account-removal policies" in ret_dim.recommendation.lower()


def test_unknown_category_recommendations_never_misleading():
    res = score_privacy_policy("Welcome to our service.")
    assert res.unknown_count == 5
    for dim in res.dimensions:
        rec = dim.recommendation.lower()
        assert dim.status == "unknown"
        assert "not provide enough information" in rec
        assert "neither safe nor risky" in rec
        assert any(word in rec for word in ("verify", "check"))
        assert "safe to share" not in rec
        assert "no risk found" not in rec
