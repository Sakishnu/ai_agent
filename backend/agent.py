"""6-step ConsentGuard AI agent workflow:
1. Observe current page
2. Extract privacy policy
3. Analyse policy statements separately from observed website behaviour
4. Calculate deterministic 0-100 privacy score
5. Check user preferences
6. Recommend a consent action (requiring explicit user approval)
"""

from __future__ import annotations

import httpx

from backend import database
from backend.analyzer import analyze_consent, extract_domain
from backend.extractor import fetch_and_extract_policy
from backend.models import (
    AgentRunRequest,
    AgentRunResponse,
    AnalyzeRequest,
    ConsentRecommendation,
    ObservedWebsiteBehaviour,
    PageSignals,
    PolicyStatementsSummary,
    UserPreferences,
)
from backend.scoring import score_privacy_policy

SEPARATION_NOTE = (
    "Policy statements and observed website behaviour (such as third-party script requests "
    "or banner controls) are reported separately. A third-party request alone does not "
    "prove that a website's policy statement is false."
)

TOLERANCE_THRESHOLDS = {
    "strict": 24,
    "balanced": 49,
    "permissive": 74,
}


def run_agent_workflow(
    request: AgentRunRequest,
    http_client: httpx.Client | None = None,
) -> AgentRunResponse:
    """Execute the 6-step privacy agent workflow without auto-clicking consent."""
    # Step 1: Observe current page behaviour
    observed = ObservedWebsiteBehaviour(
        url=request.url,
        consent_banner_detected=request.signals.consent_banner_detected,
        prechecked_boxes=request.signals.prechecked_boxes,
        missing_reject_all=request.signals.missing_reject_all,
        hidden_settings=request.signals.hidden_settings,
        forced_overlay=request.signals.forced_overlay,
        third_party_scripts_count=request.signals.third_party_scripts_count,
        has_privacy_policy_link=request.signals.has_privacy_policy_link,
        banner_action_available=request.banner_action_available,
    )

    # Step 2: Extract privacy policy (unless explicitly skipped)
    extracted_policy_text = ""
    policy_extracted = False
    policy_url = request.privacy_policy_url or ""
    extraction_error: str | None = None

    if not request.skip_policy_fetch and (request.privacy_policy_url or request.page_html or request.url.startswith("http")):
        extracted = fetch_and_extract_policy(
            url=request.url,
            page_html=request.page_html,
            policy_url=request.privacy_policy_url,
            client=http_client,
        )
        policy_url = extracted.get("source_url") or policy_url
        if extracted.get("success"):
            policy_extracted = True
            extracted_policy_text = extracted.get("readable_text", "")
        else:
            extraction_error = extracted.get("error_message")

    # Step 3: Analyse policy statements separately from observed page behaviour
    policy_findings = []
    if extracted_policy_text:
        policy_analysis = analyze_consent(
            AnalyzeRequest(
                url=policy_url or request.url,
                page_title=request.page_title,
                text=extracted_policy_text,
                signals=PageSignals(),  # Keep DOM signals out of policy-statement analysis
                save_to_history=False,
            )
        )
        policy_findings = policy_analysis.findings

    policy_statements = PolicyStatementsSummary(
        policy_extracted=policy_extracted,
        policy_url=policy_url,
        policy_findings=policy_findings,
        extraction_error=extraction_error,
    )

    # Step 4: Calculate deterministic 0-100 privacy score (prototype estimate)
    if extracted_policy_text:
        scoring_text = extracted_policy_text
        score_source = "privacy_policy"
    else:
        scoring_text = request.observed_text
        score_source = "observed_text_fallback"
    privacy_score = score_privacy_policy(scoring_text, score_source=score_source)

    # Step 5: Check user preferences
    prefs = UserPreferences(**database.get_preferences())
    max_acceptable = TOLERANCE_THRESHOLDS.get(prefs.risk_tolerance, 49)

    dim_by_key = {d.dimension: d for d in privacy_score.dimensions}
    third_party_risk = dim_by_key["third_party_sharing"].status == "detected"
    location_risk = dim_by_key["location_collection"].status == "detected"

    exceeds_tolerance = privacy_score.risk_score > max_acceptable
    violates_sharing_pref = prefs.block_third_party_sharing and third_party_risk
    violates_location_pref = prefs.block_location_tracking and location_risk
    has_dark_patterns = (
        observed.prechecked_boxes > 0
        or observed.missing_reject_all
        or observed.forced_overlay
    )

    should_reject = (
        exceeds_tolerance
        or violates_sharing_pref
        or violates_location_pref
        or has_dark_patterns
        or (prefs.reject_non_essential_by_default and privacy_score.unknown_count > 0)
    )

    # Step 6: Recommend a consent action (never auto-execute; ask user if unreliable)
    action_avail = observed.banner_action_available
    if action_avail == "none" and not observed.forced_overlay:
        if should_reject:
            recommendation = ConsentRecommendation(
                recommended_action="no_banner_detected",
                reason=(
                    "No cookie consent banner was identified during this scan. This does not confirm "
                    "tracking is absent — review the site's privacy settings or policy to limit data "
                    "collection or ad personalization."
                ),
                requires_explicit_approval=True,
                auto_executed=False,
                can_auto_execute_on_approval=False,
                manual_guidance=(
                    "Open your account or site privacy settings (usually in the footer or account menu) "
                    "to review advertising, tracking, and data-sharing controls."
                ),
            )
        else:
            recommendation = ConsentRecommendation(
                recommended_action="no_banner_detected",
                reason=(
                    "No cookie consent banner was identified during this scan, and no preference conflicts "
                    "were matched in the available text. Absence of a banner does not prove tracking is absent."
                ),
                requires_explicit_approval=True,
                auto_executed=False,
                can_auto_execute_on_approval=False,
                manual_guidance=(
                    "Check the privacy policy reference below if you want to verify how cookies or trackers are handled."
                ),
            )
    elif action_avail in {"accept_only", "unknown"} or observed.forced_overlay:
        recommendation = ConsentRecommendation(
            recommended_action="manual_action_required",
            reason=(
                "The consent banner cannot be handled reliably automatically "
                f"(detected control: '{action_avail}'). Please review and act manually."
            ),
            requires_explicit_approval=True,
            auto_executed=False,
            can_auto_execute_on_approval=False,
            manual_guidance=(
                "Open the site's cookie settings or 'Manage Preferences' link and manually "
                "disable non-essential, advertising, and third-party sharing toggles."
            ),
        )
    elif should_reject and action_avail == "reject_all":
        recommendation = ConsentRecommendation(
            recommended_action="reject_all",
            reason=(
                f"Risk score ({privacy_score.risk_score}/100) or unknown disclosures ({privacy_score.unknown_count}) "
                f"exceed your '{prefs.risk_tolerance}' preference. A 'Reject All' control is available."
            ),
            requires_explicit_approval=True,
            auto_executed=False,
            can_auto_execute_on_approval=True,
            manual_guidance="Click 'Approve & Reject All' to trigger the Reject All control.",
        )
    elif should_reject and action_avail == "manage_preferences":
        recommendation = ConsentRecommendation(
            recommended_action="customize_preferences",
            reason=(
                "Non-essential tracking or unknown disclosures conflict with your preferences, "
                "and no one-click 'Reject All' button was found."
            ),
            requires_explicit_approval=True,
            auto_executed=False,
            can_auto_execute_on_approval=False,
            manual_guidance="Click 'Manage Preferences' on the banner and disable non-essential cookies manually.",
        )
    else:
        recommendation = ConsentRecommendation(
            recommended_action="accept_essential_only",
            reason=(
                f"Prototype risk score ({privacy_score.risk_score}/100) is within your '{prefs.risk_tolerance}' "
                "tolerance and no preference conflicts were detected."
            ),
            requires_explicit_approval=True,
            auto_executed=False,
            can_auto_execute_on_approval=False,
            manual_guidance="You may proceed with essential-only consent if you approve.",
        )

    return AgentRunResponse(
        url=request.url,
        domain=extract_domain(request.url),
        observed_behaviour=observed,
        policy_statements=policy_statements,
        separation_note=SEPARATION_NOTE,
        privacy_score=privacy_score,
        preferences_checked=prefs,
        recommendation=recommendation,
    )
