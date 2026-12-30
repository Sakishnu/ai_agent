"""Deterministic 0-100 privacy risk scoring engine with configurable weights and evidence."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from backend.models import (
    DeterministicScoreResponse,
    DimensionScore,
    RiskWeights,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_WEIGHTS_PATH = PROJECT_ROOT / "data" / "scoring_weights.json"

PROTOTYPE_DISCLAIMER = (
    "Prototype estimate only — this automated score is for informational awareness "
    "and is not a legal compliance verdict or legal advice."
)

# Each dimension defines:
# - risk_patterns: patterns indicating the privacy risk is present ("detected")
# - safe_patterns: patterns indicating explicit non-collection / clear practice ("absent_disclosed")
# - mention_patterns: patterns showing the topic was discussed (if neither risk nor safe matched)
DIMENSION_SPECS: list[dict[str, Any]] = [
    {
        "key": "advertising_tracking",
        "label": "Advertising Tracking",
        "risk_patterns": [
            r"targeted advertising",
            r"personalized (ads|advertising)",
            r"cross[- ]site tracking",
            r"ad targeting",
            r"retargeting",
            r"behavioral (advertising|profiling)",
            r"advertising cookies",
        ],
        "safe_patterns": [
            r"do not (use|serve|show) (personalized|targeted) (ads|advertising)",
            r"no (third[- ]party )?advertising (cookies|tracking)",
            r"we do not track you across",
        ],
        "unknown_reason": "No clear statement about advertising tracking or personalized ads was found.",
    },
    {
        "key": "third_party_sharing",
        "label": "Third-Party Data Sharing",
        "risk_patterns": [
            r"sell your personal (data|information)",
            r"share.*with.*(third[- ]part(y|ies)|advertisers|data brokers|marketing partners|business partners|affiliates)",
            r"disclose.*to.*(third[- ]part(y|ies)|partners)",
            r"monetize your data",
        ],
        "safe_patterns": [
            r"do not (sell|rent|share) your (personal )?(data|information)",
            r"never (sell|rent|share) your (personal )?(data|information)",
            r"no sharing with third[- ]party advertisers",
        ],
        "unknown_reason": "No clear disclosure about third-party data sharing or selling was found.",
    },
    {
        "key": "sensitive_data_collection",
        "label": "Sensitive Data Collection",
        "risk_patterns": [
            r"biometric (data|information|identifiers)",
            r"facial recognition",
            r"voiceprint",
            r"health (data|information|records)",
            r"genetic (data|information)",
            r"racial or ethnic origin",
            r"political opinions",
            r"religious beliefs",
            r"financial account",
            r"social security number",
        ],
        "safe_patterns": [
            r"do not collect (sensitive|biometric|health|genetic) (data|information)",
            r"no sensitive personal (data|information) is collected",
        ],
        "unknown_reason": "No mention of whether sensitive data (e.g., biometrics, health, financial) is collected.",
    },
    {
        "key": "location_collection",
        "label": "Location Collection",
        "risk_patterns": [
            r"precise (geo)?location",
            r"gps (location|coordinates|data)",
            r"real[- ]time location",
            r"collect.*location (data|information)",
            r"track your location",
        ],
        "safe_patterns": [
            r"do not collect (precise )?(geo)?location",
            r"never track your location",
            r"no location data is collected",
        ],
        "unknown_reason": "No statement regarding GPS or precise location collection was found.",
    },
    {
        "key": "unclear_retention",
        "label": "Unclear Data Retention",
        "risk_patterns": [
            r"retain.*for as long as (we deem )?necessary",
            r"retain.*indefinitely",
            r"unlimited (retention )?period",
            r"retain.*even after.*account.*(deleted|closed)",
            r"may keep your data indefinitely",
        ],
        "safe_patterns": [
            r"retain(ed)? for (\d+|thirty|sixty|ninety) (days|months|years)",
            r"delete(d)? within \d+ (days|months)",
            r"automatically deleted after",
        ],
        "unknown_reason": "No data retention timeframe or deletion schedule was found.",
    },
]


def load_scoring_weights(weights_path: Path | None = None) -> RiskWeights:
    """Load configurable risk weights from JSON, falling back to defaults."""
    path = weights_path or DEFAULT_WEIGHTS_PATH
    if path.exists():
        raw = json.loads(path.read_text(encoding="utf-8"))
        return RiskWeights(**raw)
    return RiskWeights()


def _extract_snippet(text: str, match: re.Match[str], radius: int = 45) -> str:
    start = max(0, match.start() - radius)
    end = min(len(text), match.end() + radius)
    snippet = " ".join(text[start:end].split())
    if start > 0:
        snippet = "..." + snippet
    if end < len(text):
        snippet = snippet + "..."
    return snippet


def _collect_matches(text: str, patterns: list[str]) -> list[str]:
    snippets: list[str] = []
    for pattern in patterns:
        for match in re.finditer(pattern, text, flags=re.IGNORECASE):
            snippet = _extract_snippet(text, match)
            if snippet not in snippets:
                snippets.append(snippet)
            if len(snippets) >= 3:
                return snippets
    return snippets


def score_privacy_policy(
    text: str,
    weights: RiskWeights | None = None,
) -> DeterministicScoreResponse:
    """Deterministically score a privacy policy from 0 to 100 with evidence and unknowns."""
    active_weights = weights or load_scoring_weights()
    cleaned_text = (text or "").strip()

    weight_map = {
        "advertising_tracking": active_weights.advertising_tracking,
        "third_party_sharing": active_weights.third_party_sharing,
        "sensitive_data_collection": active_weights.sensitive_data_collection,
        "location_collection": active_weights.location_collection,
        "unclear_retention": active_weights.unclear_retention,
    }
    total_weight = sum(weight_map.values())

    dimensions: list[DimensionScore] = []
    unknown_dimensions: list[str] = []
    earned_weight = 0

    for spec in DIMENSION_SPECS:
        key = spec["key"]
        label = spec["label"]
        dim_weight = weight_map[key]

        if not cleaned_text:
            dimensions.append(
                DimensionScore(
                    dimension=key,
                    label=label,
                    status="unknown",
                    weight=dim_weight,
                    points_awarded=0,
                    evidence=[],
                    explanation=f"{label} is unknown because no policy text was provided.",
                )
            )
            unknown_dimensions.append(key)
            continue

        safe_matches = _collect_matches(cleaned_text, spec["safe_patterns"])
        risk_matches = _collect_matches(cleaned_text, spec["risk_patterns"])

        if risk_matches and not safe_matches:
            earned_weight += dim_weight
            dimensions.append(
                DimensionScore(
                    dimension=key,
                    label=label,
                    status="detected",
                    weight=dim_weight,
                    points_awarded=dim_weight,
                    evidence=risk_matches,
                    explanation=(
                        f"{label} risk detected (+{dim_weight} weight) based on {len(risk_matches)} "
                        "matching policy excerpt(s)."
                    ),
                )
            )
        elif safe_matches:
            dimensions.append(
                DimensionScore(
                    dimension=key,
                    label=label,
                    status="absent_disclosed",
                    weight=dim_weight,
                    points_awarded=0,
                    evidence=safe_matches,
                    explanation=(
                        f"{label} appears explicitly limited/disclosed (0 points) based on policy evidence."
                    ),
                )
            )
        else:
            unknown_dimensions.append(key)
            dimensions.append(
                DimensionScore(
                    dimension=key,
                    label=label,
                    status="unknown",
                    weight=dim_weight,
                    points_awarded=0,
                    evidence=[],
                    explanation=(
                        f"{label} is marked unknown (0 points, not treated as safe or risky): "
                        f"{spec['unknown_reason']}"
                    ),
                )
            )

    if total_weight == 0:
        normalized_score = 0
    else:
        normalized_score = min(100, max(0, round((earned_weight / total_weight) * 100)))

    if normalized_score >= 75:
        risk_level = "Critical"
    elif normalized_score >= 50:
        risk_level = "High"
    elif normalized_score >= 25:
        risk_level = "Medium"
    else:
        risk_level = "Low"

    detected_labels = [d.label for d in dimensions if d.status == "detected"]
    unknown_count = len(unknown_dimensions)

    if not detected_labels and unknown_count == len(DIMENSION_SPECS):
        summary = (
            "Prototype estimate: 0/100 based on 0 detected risks, but all 5 privacy dimensions "
            "are unknown due to missing information (not a safe verdict)."
        )
    elif unknown_count > 0:
        summary = (
            f"Prototype estimate: {normalized_score}/100 ({risk_level}). "
            f"Detected {len(detected_labels)} risk dimension(s); "
            f"{unknown_count} dimension(s) remain unknown due to missing information."
        )
    else:
        summary = (
            f"Prototype estimate: {normalized_score}/100 ({risk_level}). "
            f"All 5 dimensions were explicitly addressed in the policy text."
        )

    return DeterministicScoreResponse(
        risk_score=normalized_score,
        risk_level=risk_level,
        score_label="Prototype Estimate",
        is_legal_verdict=False,
        disclaimer=PROTOTYPE_DISCLAIMER,
        weights_used=active_weights,
        earned_weight=earned_weight,
        total_weight=total_weight,
        unknown_count=unknown_count,
        unknown_dimensions=unknown_dimensions,
        dimensions=dimensions,
        summary=summary,
    )
