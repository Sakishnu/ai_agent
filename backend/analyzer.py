"""Intelligent digital consent & privacy risk detection engine."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from backend.models import AnalyzeRequest, AnalyzeResponse, RiskFinding

PROJECT_ROOT = Path(__file__).resolve().parent.parent
RULES_PATH = PROJECT_ROOT / "data" / "risk_rules.json"

SEVERITY_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3}

NEGATION_CLAUSE_PATTERN = re.compile(
    r"\b(?:do not|don't|does not|doesn't|did not|never|will not|won't|no longer|without|no|not|opt out of)\b",
    flags=re.IGNORECASE,
)


def _is_negated_in_clause(text: str, match_start: int, lookback: int = 50) -> bool:
    """Return True if a negation cue appears earlier in the same clause before match_start."""
    prefix = text[max(0, match_start - lookback) : match_start]
    for sep in (".", "!", "?", ";", "\n", ","):
        idx = prefix.rfind(sep)
        if idx != -1:
            prefix = prefix[idx + 1 :]
    return NEGATION_CLAUSE_PATTERN.search(prefix) is not None


@lru_cache(maxsize=1)
def load_rules(rules_path: str | None = None) -> list[dict[str, Any]]:
    """Load and cache privacy risk rules from JSON."""
    path = Path(rules_path) if rules_path else RULES_PATH
    data = json.loads(path.read_text(encoding="utf-8"))
    return data.get("rules", [])


def extract_domain(url: str) -> str:
    """Extract normalized hostname from a URL."""
    parsed = urlparse(url if "://" in url else f"https://{url}")
    return (parsed.hostname or "unknown").lower()


def classify_risk_level(score: int) -> str:
    """Map a 0-100 numeric risk score to a human-readable severity tier."""
    if score >= 75:
        return "Critical"
    if score >= 50:
        return "High"
    if score >= 25:
        return "Medium"
    return "Low"


def _extract_snippet(text: str, match: re.Match[str], radius: int = 45) -> str:
    start = max(0, match.start() - radius)
    end = min(len(text), match.end() + radius)
    snippet = " ".join(text[start:end].split())
    if start > 0:
        snippet = "..." + snippet
    if end < len(text):
        snippet = snippet + "..."
    return snippet


def _evaluate_dom_signals(request: AnalyzeRequest) -> list[RiskFinding]:
    """Inspect DOM/UI dark-pattern signals from the extension."""
    signals = request.signals
    findings: list[RiskFinding] = []

    if signals.prechecked_boxes > 0:
        weight = min(24, signals.prechecked_boxes * 12)
        findings.append(
            RiskFinding(
                id="dom_prechecked_boxes",
                category="Dark Pattern",
                title="Pre-Checked Consent Checkboxes",
                severity="high",
                weight=weight,
                description=(
                    f"Detected {signals.prechecked_boxes} pre-checked consent or "
                    "marketing checkbox(es), which violates opt-in consent principles."
                ),
                recommendation="Uncheck all pre-selected non-essential checkboxes before submitting.",
                evidence=f"{signals.prechecked_boxes} pre-checked box(es) found on page",
            )
        )

    if signals.missing_reject_all:
        findings.append(
            RiskFinding(
                id="dom_missing_reject_all",
                category="Dark Pattern",
                title="Missing 'Reject All' Button",
                severity="high",
                weight=16,
                description=(
                    "The consent banner offers a one-click 'Accept' option without an "
                    "equally prominent 'Reject All' button."
                ),
                recommendation="Open 'Manage Preferences' to disable non-essential cookies manually.",
                evidence="Accept button present without matching Reject All control",
            )
        )

    if signals.forced_overlay:
        findings.append(
            RiskFinding(
                id="dom_forced_overlay",
                category="Dark Pattern",
                title="Blocking Consent Wall",
                severity="high",
                weight=14,
                description=(
                    "A modal overlay blocks page access until you interact with the consent prompt."
                ),
                recommendation="Avoid granting broad consent; use privacy settings or leave the site.",
                evidence="Blocking consent modal detected",
            )
        )

    if signals.hidden_settings:
        findings.append(
            RiskFinding(
                id="dom_hidden_settings",
                category="Dark Pattern",
                title="De-emphasized Privacy Settings Link",
                severity="medium",
                weight=10,
                description=(
                    "The option to customize or reject cookies is visually buried or de-emphasized."
                ),
                recommendation="Look for subtle text links like 'Manage choices' or 'More options'.",
                evidence="De-emphasized settings link detected",
            )
        )

    if signals.third_party_scripts_count > 10:
        is_heavy = signals.third_party_scripts_count > 25
        findings.append(
            RiskFinding(
                id="dom_third_party_scripts",
                category="Tracking & Profiling",
                title="High Third-Party Script Footprint",
                severity="high" if is_heavy else "medium",
                weight=14 if is_heavy else 8,
                description=(
                    f"Page loads {signals.third_party_scripts_count} external third-party scripts, "
                    "increasing tracking and data-leakage surface."
                ),
                recommendation="Use a tracker blocker or reject analytics/advertising cookies.",
                evidence=f"{signals.third_party_scripts_count} external scripts detected",
            )
        )

    if signals.consent_banner_detected and not signals.has_privacy_policy_link:
        findings.append(
            RiskFinding(
                id="dom_missing_privacy_link",
                category="Transparency",
                title="No Visible Privacy Policy Link",
                severity="medium",
                weight=8,
                description=(
                    "A consent prompt was detected, but no clear link to a privacy policy was found."
                ),
                recommendation="Locate the site's privacy policy in the footer before consenting.",
                evidence="Privacy policy link not found near consent prompt",
            )
        )

    return findings


def analyze_consent(request: AnalyzeRequest) -> AnalyzeResponse:
    """Analyze consent text and DOM signals to produce a privacy risk report."""
    text = (request.text or "").strip()
    rules = load_rules()
    findings: list[RiskFinding] = []
    seen_ids: set[str] = set()

    for rule in rules:
        for pattern in rule.get("patterns", []):
            match = re.search(pattern, text, flags=re.IGNORECASE)
            if match:
                if _is_negated_in_clause(text, match.start()):
                    continue
                rule_id = rule["id"]
                if rule_id in seen_ids:
                    break
                seen_ids.add(rule_id)
                findings.append(
                    RiskFinding(
                        id=rule_id,
                        category=rule["category"],
                        title=rule["title"],
                        severity=rule["severity"],
                        weight=int(rule["weight"]),
                        description=rule["description"],
                        recommendation=rule["recommendation"],
                        evidence=_extract_snippet(text, match),
                    )
                )
                break

    for dom_finding in _evaluate_dom_signals(request):
        if dom_finding.id not in seen_ids:
            seen_ids.add(dom_finding.id)
            findings.append(dom_finding)

    findings.sort(
        key=lambda f: (SEVERITY_ORDER.get(f.severity, 99), -f.weight, f.title)
    )

    raw_score = sum(f.weight for f in findings)
    risk_score = min(100, max(0, raw_score))
    risk_level = classify_risk_level(risk_score)

    recommendations: list[str] = []
    for f in findings:
        if f.recommendation not in recommendations:
            recommendations.append(f.recommendation)

    if not findings:
        recommendations.append(
            "No major consent dark patterns or risky clauses detected. Still review settings if unsure."
        )
        summary = "Low privacy risk: no high-risk consent clauses or dark patterns were detected."
    else:
        top_titles = ", ".join(f.title for f in findings[:2])
        summary = (
            f"{risk_level} privacy risk ({risk_score}/100): detected {len(findings)} issue(s), "
            f"including {top_titles}."
        )

    return AnalyzeResponse(
        url=request.url,
        domain=extract_domain(request.url),
        page_title=request.page_title,
        risk_score=risk_score,
        risk_level=risk_level,
        findings=findings,
        recommendations=recommendations,
        summary=summary,
        signals=request.signals,
    )
