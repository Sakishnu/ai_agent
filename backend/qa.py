"""Local Privacy Q&A engine for ConsentGuard AI (no external paid APIs)."""

from __future__ import annotations

from typing import Any

from backend.analyzer import analyze_consent
from backend.models import AnalyzeRequest, PrivacyQAResponse

KNOWLEDGE_BASE: list[dict[str, Any]] = [
    {
        "topic": "Data Selling & Brokers",
        "keywords": ["sell", "broker", "monetize", "advertiser", "third party", "third-party"],
        "answer": (
            "When a policy allows selling or sharing personal data with advertisers or data brokers, "
            "your profile and browsing behavior can be combined and resold across networks."
        ),
        "action": "Look for a 'Do Not Sell or Share My Personal Information' link or reject non-essential cookies.",
    },
    {
        "topic": "Cookie Banners & Reject All",
        "keywords": ["cookie", "banner", "reject", "accept all", "dark pattern", "pre-checked", "prechecked"],
        "answer": (
            "Cookie banners that highlight 'Accept All' while hiding or omitting 'Reject All'—or pre-check "
            "marketing boxes—use dark patterns to nudge you into broader tracking consent."
        ),
        "action": "Open 'Manage Preferences' to disable analytics and advertising cookies, and uncheck pre-selected boxes.",
    },
    {
        "topic": "Legitimate Interest",
        "keywords": ["legitimate interest", "gdpr", "opt out", "opt-out"],
        "answer": (
            "'Legitimate interest' is a GDPR legal basis sometimes used by sites to enable tracking or "
            "partner data sharing without explicit opt-in, requiring you to manually object."
        ),
        "action": "Check the 'Legitimate Interest' tab in cookie settings and toggle off each partner or purpose.",
    },
    {
        "topic": "AI Training & Automated Profiling",
        "keywords": ["ai", "train", "model", "machine learning", "automated", "profiling"],
        "answer": (
            "Some services use your uploaded content, prompts, or interactions to train AI models or run "
            "automated profiling, which may persist even after you stop using the service."
        ),
        "action": "Disable model-training opt-ins in account privacy settings before sharing sensitive data.",
    },
    {
        "topic": "Sensitive Data (Biometrics & Location)",
        "keywords": ["biometric", "facial", "voice", "location", "gps", "health", "genetic"],
        "answer": (
            "Biometric identifiers, health data, and precise GPS location are high-risk categories because "
            "they cannot be easily changed if leaked and can reveal sensitive personal habits."
        ),
        "action": "Deny precise location or biometric permissions unless strictly required for core functionality.",
    },
    {
        "topic": "Data Retention & Deletion",
        "keywords": ["retain", "retention", "delete", "indefinitely", "storage", "keep"],
        "answer": (
            "Vague retention clauses ('as long as necessary' or 'indefinitely') mean your data may be stored "
            "long after you close your account."
        ),
        "action": "Submit a formal data deletion request under GDPR/CCPA if you stop using the service.",
    },
]


def answer_privacy_question(
    question: str,
    policy_text: str | None = None,
    stored_scan: dict[str, Any] | None = None,
) -> PrivacyQAResponse:
    """Answer a privacy question using optional policy/scan context and local rules."""
    q_lower = question.lower()
    matched_topics: list[str] = []
    answer_parts: list[str] = []
    suggested_actions: list[str] = []
    risk_context_used = False

    if stored_scan is not None:
        risk_context_used = True
        findings = stored_scan.get("findings", [])
        answer_parts.append(
            f"Based on the stored report for {stored_scan['domain']} "
            f"(Risk Score: {stored_scan['risk_score']}/100 - {stored_scan['risk_level']}): "
            f"{stored_scan['summary']}"
        )
        for f in findings[:3]:
            matched_topics.append(f["title"])
            if f["recommendation"] not in suggested_actions:
                suggested_actions.append(f["recommendation"])

    elif policy_text and policy_text.strip():
        risk_context_used = True
        analysis = analyze_consent(
            AnalyzeRequest(
                url="https://qa-context.local",
                page_title="Q&A Context",
                text=policy_text,
                save_to_history=False,
            )
        )
        answer_parts.append(
            f"Analysis of the provided policy text shows {analysis.risk_level} risk "
            f"({analysis.risk_score}/100). {analysis.summary}"
        )
        for f in analysis.findings[:3]:
            matched_topics.append(f.title)
            if f.recommendation not in suggested_actions:
                suggested_actions.append(f.recommendation)

    for entry in KNOWLEDGE_BASE:
        if any(kw in q_lower for kw in entry["keywords"]):
            if entry["topic"] not in matched_topics:
                matched_topics.append(entry["topic"])
            answer_parts.append(entry["answer"])
            if entry["action"] not in suggested_actions:
                suggested_actions.append(entry["action"])

    if not answer_parts:
        matched_topics.append("General Digital Consent")
        answer_parts.append(
            "Digital consent notices should be specific, freely given, and as easy to reject as to accept. "
            "Watch out for pre-checked boxes, third-party data sharing, and missing 'Reject All' controls."
        )
        suggested_actions.append(
            "Review cookie preferences before accepting and paste any suspicious clause into ConsentGuard AI for a risk check."
        )

    return PrivacyQAResponse(
        question=question,
        answer=" ".join(answer_parts),
        risk_context_used=risk_context_used,
        matched_topics=matched_topics,
        suggested_actions=suggested_actions,
    )
