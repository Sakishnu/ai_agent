"""Deterministic 0-100 privacy risk scoring engine with configurable weights and evidence."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from backend.analyzer import classify_risk_level
from backend.models import (
    DeterministicScoreResponse,
    DimensionScore,
    RiskWeights,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_WEIGHTS_PATH = PROJECT_ROOT / "data" / "scoring_weights.json"
SCORING_VERSION = "2.0.0"

PROTOTYPE_DISCLAIMER = (
    "Prototype estimate only — this automated score is for informational awareness "
    "and is not a legal compliance verdict or legal advice."
)

VALID_SCORE_SOURCES = {"privacy_policy", "observed_text_fallback", "manual_text"}

NEGATION_PATTERN = re.compile(
    r"\b(?:do not|don't|does not|doesn't|did not|never|will not|won't|no longer|without|no)\b",
    flags=re.IGNORECASE,
)

# Each dimension defines:
# - risk_patterns: patterns indicating the privacy risk is present ("detected")
# - safe_patterns: patterns indicating explicit non-collection / clear practice ("absent_disclosed")
# - unknown_reason: explanation used when neither risk nor safe patterns matched
# - recommendations: plain-language guidance keyed by outcome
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
        "recommendations": {
            "detected": "Advertising or personalized tracking is mentioned. Review cookie and ad preferences to disable non-essential tracking.",
            "conflict": "Disclosures about advertising tracking conflict. Check cookie and ad preferences to confirm what is active.",
            "absent_disclosed": "Advertising tracking appears limited in the policy text. Keep cookie settings on essential-only.",
            "unknown": "The policy does not provide enough information about advertising tracking (neither safe nor risky). Check cookie or ad settings manually to verify.",
        },
    },
    {
        "key": "third_party_sharing",
        "label": "Third-Party Data Sharing",
        "risk_patterns": [
            r"sell your personal (data|information)",
            r"share[^.!?\n]{0,120}\bwith\b[^.!?\n]{0,120}\b(third[- ]part(y|ies)|advertisers|data brokers|marketing partners|business partners|affiliates)\b",
            r"disclose[^.!?\n]{0,120}\bto\b[^.!?\n]{0,120}\b(third[- ]part(y|ies)|partners)\b",
            r"monetize your data",
        ],
        "safe_patterns": [
            r"do not (sell|rent|share) your (personal )?(data|information)",
            r"never (sell|rent|share) your (personal )?(data|information)",
            r"no sharing with third[- ]party advertisers",
        ],
        "unknown_reason": "No clear disclosure about third-party data sharing or selling was found.",
        "recommendations": {
            "detected": "Third-party data sharing is mentioned without a clear purpose. Review privacy controls and opt out of non-essential sharing.",
            "conflict": "Statements about third-party sharing conflict. Read the sharing section carefully and review partner settings.",
            "absent_disclosed": "Policy text limits selling or sharing personal data. Still review partner toggles if prompted.",
            "unknown": "The policy does not provide enough information about third-party data sharing (neither safe nor risky). Check privacy settings or the full policy to verify.",
        },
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
        "recommendations": {
            "detected": "Sensitive personal information is mentioned. Check why it is needed and share it only if strictly necessary.",
            "conflict": "Statements about sensitive data conflict. Verify which sensitive categories are excluded or collected before sharing.",
            "absent_disclosed": "Policy states sensitive data is not collected. Avoid submitting unnecessary sensitive details.",
            "unknown": "The policy does not provide enough information about sensitive data collection (neither safe nor risky). Verify before entering health, biometric, or financial details.",
        },
    },
    {
        "key": "location_collection",
        "label": "Location Collection",
        "risk_patterns": [
            r"precise (geo)?location",
            r"gps (location|coordinates|data)",
            r"real[- ]time location",
            r"collect[^.!?\n]{0,120}\blocation (data|information)\b",
            r"track your location",
        ],
        "safe_patterns": [
            r"do not collect (precise )?(geo)?location",
            r"never track your location",
            r"no location data is collected",
        ],
        "unknown_reason": "No statement regarding GPS or precise location collection was found.",
        "recommendations": {
            "detected": "Location collection is mentioned. Allow location access only when necessary for the feature you want to use.",
            "conflict": "Statements about location collection conflict. Review browser or device location permissions before allowing access.",
            "absent_disclosed": "Policy states location data is not collected. Keep device location permission off if unused.",
            "unknown": "The policy does not provide enough information about location collection (neither safe nor risky). Check browser or device permission prompts to verify.",
        },
    },
    {
        "key": "unclear_retention",
        "label": "Unclear Data Retention",
        "risk_patterns": [
            r"retain[^.!?\n]{0,120}\bfor as long as (we deem )?necessary\b",
            r"retain[^.!?\n]{0,120}\bindefinitely\b",
            r"unlimited (retention )?period",
            r"retain[^.!?\n]{0,120}\beven after[^.!?\n]{0,80}\baccount[^.!?\n]{0,40}\b(deleted|closed)\b",
            r"may keep your data indefinitely",
        ],
        "safe_patterns": [
            r"retain(ed)? for (\d+|thirty|sixty|ninety) (days|months|years)",
            r"delete(d)? within \d+ (days|months)",
            r"automatically deleted after",
        ],
        "unknown_reason": "No data retention timeframe or deletion schedule was found.",
        "recommendations": {
            "detected": "The policy does not set a clear deletion timeframe for your data. Check account deletion and data-removal options.",
            "conflict": "Statements about retention timeframes conflict. Check which data is deleted on a schedule and which may be kept longer.",
            "absent_disclosed": "A concrete retention or deletion timeframe is stated in the policy text.",
            "unknown": "The policy does not provide enough information about data retention (neither safe nor risky). Check the deletion or account-removal policy before signing up.",
        },
    },
]


def classify_scorecard_level(score: int) -> tuple[str, str, str]:
    """Map a 0-100 risk score to the three-colour accessible Risk Scorecard scale.

    Returns: (scorecard_level, scorecard_color, scorecard_label)
    - 0-30:  LOW RISK (Green)
    - 31-60: MEDIUM RISK (Yellow)
    - 61-100: HIGH RISK (Red)
    """
    if score <= 30:
        return ("LOW RISK", "green", "LOW RISK (Green)")
    if score <= 60:
        return ("MEDIUM RISK", "yellow", "MEDIUM RISK (Yellow)")
    return ("HIGH RISK", "red", "HIGH RISK (Red)")


def load_scoring_weights(weights_path: Path | None = None) -> RiskWeights:
    """Load configurable risk weights from JSON, falling back to defaults when absent."""
    path = weights_path or DEFAULT_WEIGHTS_PATH
    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                raise ValueError("Scoring weights JSON must be an object.")
            return RiskWeights(**raw)
        except (json.JSONDecodeError, TypeError, ValueError) as exc:
            raise ValueError(f"Invalid scoring weights file at {path}: {exc}") from exc
    return RiskWeights()


def _extract_snippet(text: str, match: re.Match[str], max_radius: int = 90) -> str:
    """Extract a clean, sentence- and word-boundary-aware snippet around a match."""
    left_limit = max(0, match.start() - max_radius)
    right_limit = min(len(text), match.end() + max_radius)

    # Prefer starting after the nearest preceding sentence boundary within max_radius.
    start = left_limit
    left_window = text[left_limit : match.start()]
    boundary_positions = [left_window.rfind(sep) for sep in (". ", "! ", "? ", "\n")]
    best_left = max(boundary_positions)
    if best_left != -1:
        start = left_limit + best_left + 1
        while start < match.start() and text[start].isspace():
            start += 1
    elif start > 0 and not text[start - 1].isspace():
        next_space = text.find(" ", start, match.start())
        if next_space != -1:
            start = next_space + 1

    # Prefer ending at the nearest following sentence boundary within max_radius.
    end = right_limit
    right_window = text[match.end() : right_limit]
    end_positions = [
        idx + (0 if sep == "\n" else 1)
        for sep in (".", "!", "?", "\n")
        if (idx := right_window.find(sep)) != -1
    ]
    if end_positions:
        end = match.end() + min(end_positions)
    elif end < len(text) and not text[end].isspace():
        prev_space = text.rfind(" ", match.end(), end)
        if prev_space != -1:
            end = prev_space

    snippet = " ".join(text[start:end].split())
    if start > 0 and not snippet.startswith("..."):
        snippet = "..." + snippet
    if end < len(text) and not snippet.endswith((".", "!", "?")):
        snippet = snippet + "..."
    return snippet


def _is_negated_in_clause(text: str, match_start: int, lookback: int = 50) -> bool:
    """Return True if a negation cue appears earlier in the same clause before match_start."""
    window_start = max(0, match_start - lookback)
    prefix = text[window_start:match_start]
    # Stop at the nearest clause/sentence boundary so earlier sentences do not negate later ones.
    for sep in (".", "!", "?", ";", "\n", ","):
        idx = prefix.rfind(sep)
        if idx != -1:
            prefix = prefix[idx + 1 :]
    return NEGATION_PATTERN.search(prefix) is not None


SHARING_ADVERTISING_PATTERN = re.compile(
    r"\b(sell|monetize|data brokers?|advertisers?|marketing partners?|ad targeting|advertising)\b",
    flags=re.IGNORECASE,
)
SHARING_REWARD_PATTERN = re.compile(
    r"\b(rewards?|cashback|vouchers?|fulfil(?:l|ment)?|loyalty|prizes?|redemption|offer partners?)\b",
    flags=re.IGNORECASE,
)
SHARING_SERVICE_PROVIDER_PATTERN = re.compile(
    r"\b("
    r"service providers?|hosting|cloud|payment processors?|vendors?|infrastructure|"
    r"sub[- ]?processors?|technical support|analytics providers?|operate our service|"
    r"fulfil(?:l|ment)? of (?:orders|bookings)|"
    r"process(?:es|ed|ing)?\s+(?:the\s+|your\s+|personal\s+)?(?:data|information)\s+on\s+[^.!?\n]{0,40}\bbehalf\b|"
    r"engaged\s+by\s+[^.!?\n]{0,40}\b(?:to|may)\s+process(?:es|ed|ing)?\s+(?:the\s+|your\s+|personal\s+)?(?:data|information)\b"
    r")",
    flags=re.IGNORECASE,
)

LOCATION_FUNCTIONAL_PATTERN = re.compile(
    r"\b(boarding(?: points?)?|drop(?:ping)?(?: points?)?|pick[- ]?up|stations?|routes?|navigation|nearest|nearby|delivery|bookings?|maps?|bus(?:es)?|stops?|find(?:ing)? your|current location to)\b",
    flags=re.IGNORECASE,
)
LOCATION_CONTINUOUS_PATTERN = re.compile(
    r"\b(background|continuous(?:ly)?|always[- ]on|even when (?:the )?app is closed|even when not in use|constantly|real[- ]time tracking|track your location)\b",
    flags=re.IGNORECASE,
)
LOCATION_THIRD_PARTY_PATTERN = re.compile(
    r"\b(share[^.!?\n]{0,60}location|disclose[^.!?\n]{0,60}location|location[^.!?\n]{0,60}(?:third[- ]part(?:y|ies)|advertisers?|partners?))\b",
    flags=re.IGNORECASE,
)


def _normalize_for_dedup(snippet: str) -> str:
    """Normalize a snippet for duplicate and near-identical comparison."""
    cleaned = snippet.strip().strip("\"'“”‘’")
    cleaned = re.sub(r"^\.\.\.|\.\.\.$", "", cleaned).strip()
    cleaned = re.sub(r"[^a-z0-9\s]", " ", cleaned.lower())
    return " ".join(cleaned.split())


def _is_near_duplicate(candidate: str, existing: list[str]) -> int | None:
    """Return index of a duplicate/near-identical existing snippet, or None if unique.

    Preserves distinct statements while collapsing exact, substring, and
    high-overlap (>= 0.85 Jaccard on >= 5 tokens) repeats.
    """
    norm_cand = _normalize_for_dedup(candidate)
    if not norm_cand:
        return 0 if existing else None
    cand_tokens = set(norm_cand.split())

    for idx, item in enumerate(existing):
        norm_item = _normalize_for_dedup(item)
        if norm_cand == norm_item:
            return idx
        if norm_cand in norm_item or norm_item in norm_cand:
            return idx
        item_tokens = set(norm_item.split())
        if len(cand_tokens) >= 5 and len(item_tokens) >= 5:
            union = cand_tokens | item_tokens
            if union and (len(cand_tokens & item_tokens) / len(union)) >= 0.85:
                return idx
    return None


def _deduplicate_snippets(snippets: list[str], limit: int | None = None) -> list[str]:
    """Deduplicate snippets, preferring the longer snippet when one contains the other."""
    unique: list[str] = []
    for snippet in snippets:
        dup_idx = _is_near_duplicate(snippet, unique)
        if dup_idx is None:
            unique.append(snippet)
        else:
            existing_norm = _normalize_for_dedup(unique[dup_idx])
            cand_norm = _normalize_for_dedup(snippet)
            if len(cand_norm) > len(existing_norm) and existing_norm in cand_norm:
                unique[dup_idx] = snippet
        if limit is not None and len(unique) >= limit:
            break
    return unique[:limit] if limit is not None else unique


SENSITIVE_TYPE_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(biometric(?:s| data| information| identifiers)?|facial recognition|voiceprint)\b", re.I), "biometric"),
    (re.compile(r"\bhealth (data|information|records)\b", re.I), "health"),
    (re.compile(r"\bgenetic (data|information)\b", re.I), "genetic"),
    (re.compile(r"\bfinancial account\b", re.I), "financial account"),
    (re.compile(r"\bsocial security number\b", re.I), "Social Security number"),
    (re.compile(r"\bracial or ethnic origin\b", re.I), "racial or ethnic origin"),
    (re.compile(r"\bpolitical opinions\b", re.I), "political opinions"),
    (re.compile(r"\breligious beliefs\b", re.I), "religious beliefs"),
]


def _classify_dimension_context(
    key: str,
    risk_matches: list[str],
    default_explanation: str,
    default_recommendation: str,
) -> tuple[list[str], str, str]:
    """Add evidence-grounded sub-categories, explanations, and recommendations without altering weights."""
    combined = " ".join(risk_matches)
    sub_categories: list[str] = []

    if key == "advertising_tracking":
        details: list[str] = []
        if re.search(r"cross[- ]site tracking", combined, re.I):
            details.append("cross-site tracking")
        if re.search(r"personalized (ads|advertising)|targeted advertising|ad targeting|behavioral (advertising|profiling)", combined, re.I):
            details.append("personalized or targeted advertising")
        if re.search(r"retargeting", combined, re.I):
            details.append("retargeting")
        if re.search(r"advertising cookies", combined, re.I):
            details.append("advertising cookies")
        if details:
            rec = (
                f"Detected {', '.join(details)}. Review advertising and cookie preferences "
                "to turn off non-essential tracking (or enable Global Privacy Control)."
            )
            return sub_categories, default_explanation, rec
        return sub_categories, default_explanation, default_recommendation

    if key == "third_party_sharing":
        has_ad = SHARING_ADVERTISING_PATTERN.search(combined) is not None
        has_reward = SHARING_REWARD_PATTERN.search(combined) is not None
        has_sp = SHARING_SERVICE_PROVIDER_PATTERN.search(combined) is not None

        if has_ad:
            sub_categories.append("Selling or advertising sharing")
        if has_reward:
            sub_categories.append("Reward fulfilment / stated purpose")
        if has_sp:
            sub_categories.append("Service-provider processing")
        if not sub_categories:
            sub_categories.append("General third-party / partner sharing")

        parts = []
        rec_parts = []
        if has_ad:
            parts.append("selling personal information or sharing with advertisers/marketing partners")
            rec_parts.append("Look for a 'Do Not Sell or Share' option or reject advertising sharing.")
        if has_reward:
            parts.append("sharing for reward fulfilment or a stated redemption purpose")
            rec_parts.append("Personal information may be shared with reward partners to deliver rewards you claim; check if participation is optional.")
        if has_sp:
            parts.append("third-party service-provider processing (not automatically the same as selling data)")
            rec_parts.append("Service providers process data to help run the site — this is not the same as selling data.")
        if not parts:
            parts.append("sharing personal data with third parties or partners (specific purpose not clearly specified)")

        explanation = (
            f"{default_explanation} Context identified from excerpts: {'; '.join(parts)}."
        )
        rec = " ".join(rec_parts) if rec_parts else default_recommendation
        return sub_categories, explanation, rec

    if key == "sensitive_data_collection":
        found_types = [
            label for pat, label in SENSITIVE_TYPE_PATTERNS if pat.search(combined)
        ]
        if found_types:
            rec = (
                f"Sensitive data mentioned: {', '.join(found_types)}. "
                "Review why it is needed and provide it only if strictly necessary."
            )
            return sub_categories, default_explanation, rec
        return sub_categories, default_explanation, default_recommendation

    if key == "location_collection":
        has_func = LOCATION_FUNCTIONAL_PATTERN.search(combined) is not None
        has_cont = LOCATION_CONTINUOUS_PATTERN.search(combined) is not None
        has_tp = LOCATION_THIRD_PARTY_PATTERN.search(combined) is not None

        if has_func:
            sub_categories.append("Functional location usage")
        if has_cont:
            sub_categories.append("Continuous / background tracking")
        if has_tp:
            sub_categories.append("Location sharing with third parties")
        if not sub_categories:
            sub_categories.append("Location collection (purpose not specified)")

        parts = []
        rec_parts = []
        if has_func:
            parts.append("functional location usage (such as finding boarding points, stops, or nearby services — not treated as malicious or excessive by itself)")
        if has_cont:
            parts.append("continuous or background location tracking")
        if has_tp:
            parts.append("sharing location information with third parties")
        if not parts:
            parts.append("location collection without a clearly stated purpose in the matched excerpt")

        explanation = (
            f"{default_explanation} Context identified from excerpts: {'; '.join(parts)}."
        )
        if has_cont or has_tp:
            rec_parts.append("Background tracking or third-party location sharing is mentioned — set permission to 'While Using the App' or deny it unless necessary.")
            if has_func:
                rec_parts.append("You can allow access only while using location features.")
        elif has_func:
            rec_parts.append("Location appears to be used for active features (e.g., finding nearby boarding points). Allow access only when needed, or enter locations manually.")
        else:
            rec_parts.append(default_recommendation)
        return sub_categories, explanation, " ".join(rec_parts)

    if key == "unclear_retention":
        reasons: list[str] = []
        if re.search(r"indefinitely|unlimited (retention )?period", combined, re.I):
            reasons.append("data may be kept indefinitely or without a set time limit")
        if re.search(r"for as long as (we deem )?necessary", combined, re.I):
            reasons.append("no specific retention period is stated beyond 'as long as necessary'")
        if re.search(r"even after[^.!?\n]{0,80}\baccount[^.!?\n]{0,40}\b(deleted|closed)", combined, re.I):
            reasons.append("data may be retained even after account deletion or closure")
        if reasons:
            rec = (
                f"Unclear retention ({'; '.join(reasons)}). "
                "Check deletion and account-removal policies before storing personal data."
            )
            return sub_categories, default_explanation, rec
        return sub_categories, default_explanation, default_recommendation

    return sub_categories, default_explanation, default_recommendation


def _collect_matches(
    text: str,
    patterns: list[str],
    *,
    max_snippets: int = 3,
    apply_negation_guard: bool = False,
) -> list[str]:
    """Collect unique, non-redundant evidence snippets, taking one per pattern before repeats."""
    per_pattern_first: list[str] = []
    overflow: list[str] = []
    all_seen: list[str] = []

    for pattern in patterns:
        pattern_hit_taken = False
        for match in re.finditer(pattern, text, flags=re.IGNORECASE):
            if apply_negation_guard and _is_negated_in_clause(text, match.start()):
                continue
            snippet = _extract_snippet(text, match)
            dup_idx = _is_near_duplicate(snippet, all_seen)
            if dup_idx is not None:
                continue
            all_seen.append(snippet)
            if not pattern_hit_taken:
                per_pattern_first.append(snippet)
                pattern_hit_taken = True
            else:
                overflow.append(snippet)

    combined = _deduplicate_snippets(per_pattern_first + overflow, limit=max_snippets)
    return combined


def _merge_evidence(primary: list[str], secondary: list[str], limit: int = 6) -> list[str]:
    """Merge two evidence lists while removing exact and near-identical duplicates."""
    return _deduplicate_snippets(primary + secondary, limit=limit)


def _determine_confidence(
    assessed_count: int,
    coverage_percent: float,
    conflict_count: int,
) -> str:
    """Estimate scorecard confidence strictly from disclosure coverage and conflicts."""
    if assessed_count == 0:
        return "insufficient_data"
    if coverage_percent >= 80.0 and conflict_count == 0:
        return "high"
    if coverage_percent >= 40.0:
        return "medium"
    return "low"


def score_privacy_policy(
    text: str,
    weights: RiskWeights | None = None,
    *,
    score_source: str = "manual_text",
) -> DeterministicScoreResponse:
    """Deterministically score a privacy policy from 0 to 100 with evidence and unknowns."""
    active_weights = weights or load_scoring_weights()
    normalized_source = score_source if score_source in VALID_SCORE_SOURCES else "manual_text"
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
    assessed_weight = 0
    detected_count = 0
    disclosed_count = 0
    conflict_count = 0

    for spec in DIMENSION_SPECS:
        key = spec["key"]
        label = spec["label"]
        dim_weight = weight_map[key]
        recs = spec["recommendations"]

        if not cleaned_text:
            dimensions.append(
                DimensionScore(
                    dimension=key,
                    label=label,
                    status="unknown",
                    weight=dim_weight,
                    points_awarded=0,
                    evidence=[],
                    explanation=(
                        f"{label} is unknown (0 points, not treated as safe or risky) "
                        "because no policy text was provided."
                    ),
                    has_conflict=False,
                    risk_evidence=[],
                    safe_evidence=[],
                    matched_signal_count=0,
                    sub_score=0,
                    recommendation=recs["unknown"],
                )
            )
            unknown_dimensions.append(key)
            continue

        safe_matches = _collect_matches(cleaned_text, spec["safe_patterns"], apply_negation_guard=False)
        risk_matches = _collect_matches(cleaned_text, spec["risk_patterns"], apply_negation_guard=True)

        if risk_matches and safe_matches:
            earned_weight += dim_weight
            assessed_weight += dim_weight
            detected_count += 1
            conflict_count += 1
            base_explanation = (
                f"{label} contains conflicting statements (+{dim_weight} weight): "
                f"found {len(risk_matches)} risk-indicating excerpt(s) and "
                f"{len(safe_matches)} limiting/safe excerpt(s). Conflicting statements "
                "require user attention and do not automatically indicate deception."
            )
            sub_cats, nuanced_explanation, _ = _classify_dimension_context(
                key, risk_matches, base_explanation, recs["conflict"]
            )
            dimensions.append(
                DimensionScore(
                    dimension=key,
                    label=label,
                    status="detected",
                    weight=dim_weight,
                    points_awarded=dim_weight,
                    evidence=_merge_evidence(risk_matches, safe_matches, limit=6),
                    explanation=nuanced_explanation,
                    has_conflict=True,
                    risk_evidence=risk_matches,
                    safe_evidence=safe_matches,
                    matched_signal_count=len(risk_matches) + len(safe_matches),
                    sub_score=100,
                    recommendation=recs["conflict"],
                    sub_categories=sub_cats,
                )
            )
        elif risk_matches:
            earned_weight += dim_weight
            assessed_weight += dim_weight
            detected_count += 1
            base_explanation = (
                f"{label} risk detected (+{dim_weight} weight) based on {len(risk_matches)} "
                "matching policy excerpt(s)."
            )
            sub_cats, nuanced_explanation, nuanced_rec = _classify_dimension_context(
                key, risk_matches, base_explanation, recs["detected"]
            )
            dimensions.append(
                DimensionScore(
                    dimension=key,
                    label=label,
                    status="detected",
                    weight=dim_weight,
                    points_awarded=dim_weight,
                    evidence=risk_matches,
                    explanation=nuanced_explanation,
                    has_conflict=False,
                    risk_evidence=risk_matches,
                    safe_evidence=[],
                    matched_signal_count=len(risk_matches),
                    sub_score=100,
                    recommendation=nuanced_rec,
                    sub_categories=sub_cats,
                )
            )
        elif safe_matches:
            assessed_weight += dim_weight
            disclosed_count += 1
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
                    has_conflict=False,
                    risk_evidence=[],
                    safe_evidence=safe_matches,
                    matched_signal_count=len(safe_matches),
                    sub_score=0,
                    recommendation=recs["absent_disclosed"],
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
                    has_conflict=False,
                    risk_evidence=[],
                    safe_evidence=[],
                    matched_signal_count=0,
                    sub_score=0,
                    recommendation=recs["unknown"],
                )
            )

    if total_weight == 0:
        normalized_score = 0
    else:
        normalized_score = min(100, max(0, round((earned_weight / total_weight) * 100)))

    if assessed_weight == 0:
        assessed_risk_score: int | None = None
    else:
        assessed_risk_score = min(100, max(0, round((earned_weight / assessed_weight) * 100)))

    risk_level = classify_risk_level(normalized_score)
    scorecard_level, scorecard_color, scorecard_label = classify_scorecard_level(normalized_score)

    unknown_count = len(unknown_dimensions)
    assessed_count = detected_count + disclosed_count
    coverage_percent = round((assessed_count / len(DIMENSION_SPECS)) * 100, 1)
    confidence_level = _determine_confidence(assessed_count, coverage_percent, conflict_count)

    conflict_note = (
        f" {conflict_count} dimension(s) contain conflicting statements requiring user attention "
        "(conflicts do not prove deception)."
        if conflict_count > 0
        else ""
    )

    if unknown_count == len(DIMENSION_SPECS):
        summary = (
            f"Prototype estimate: {normalized_score}/100 ({scorecard_label}), assessed risk score: "
            "unavailable (0% coverage). All 5 privacy dimensions are unknown due to missing "
            "information — unknown items are not evidence of safety."
        )
    elif unknown_count > 0:
        summary = (
            f"Prototype estimate: {normalized_score}/100 ({scorecard_label}, legacy tier: {risk_level}). "
            f"Assessed risk score: {assessed_risk_score}/100 across {coverage_percent:.0f}% disclosed "
            f"dimensions (confidence: {confidence_level}). Detected {detected_count} risk dimension(s); "
            f"{unknown_count} dimension(s) remain unknown and are not treated as safe.{conflict_note}"
        )
    else:
        summary = (
            f"Prototype estimate: {normalized_score}/100 ({scorecard_label}, legacy tier: {risk_level}). "
            f"Assessed risk score: {assessed_risk_score}/100 across 100% disclosed dimensions "
            f"(confidence: {confidence_level}). All 5 dimensions were explicitly addressed in the policy text."
            f"{conflict_note}"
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
        scorecard_level=scorecard_level,
        scorecard_color=scorecard_color,
        scorecard_label=scorecard_label,
        assessed_risk_score=assessed_risk_score,
        assessed_weight=assessed_weight,
        detected_count=detected_count,
        disclosed_count=disclosed_count,
        conflict_count=conflict_count,
        coverage_percent=coverage_percent,
        confidence_level=confidence_level,
        score_source=normalized_source,
        scoring_version=SCORING_VERSION,
    )
