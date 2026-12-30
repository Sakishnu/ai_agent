"""Tests for the deterministic 0-100 privacy risk scoring engine."""

from __future__ import annotations

from fastapi.testclient import TestClient

from backend.main import app
from backend.models import RiskWeights
from backend.scoring import score_privacy_policy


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
