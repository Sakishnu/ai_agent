"""Pydantic request and response models for ConsentGuard AI."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field, field_validator


class HealthResponse(BaseModel):
    """Health-check response schema."""

    status: str
    service: str
    version: str


class PageSignals(BaseModel):
    """DOM and UI dark-pattern signals collected from a webpage."""

    prechecked_boxes: int = Field(default=0, ge=0)
    missing_reject_all: bool = False
    hidden_settings: bool = False
    forced_overlay: bool = False
    third_party_scripts_count: int = Field(default=0, ge=0)
    has_privacy_policy_link: bool = True
    consent_banner_detected: bool = False


class AnalyzeRequest(BaseModel):
    """Input payload for consent and privacy risk analysis."""

    url: str = Field(default="https://manual-input.local", max_length=2048)
    page_title: str = Field(default="", max_length=512)
    text: str = Field(default="", max_length=100000)
    signals: PageSignals = Field(default_factory=PageSignals)
    save_to_history: bool = True


class RiskFinding(BaseModel):
    """A single detected privacy risk or dark pattern."""

    id: str
    category: str
    title: str
    severity: str
    weight: int
    description: str
    recommendation: str
    evidence: str = ""


class AnalyzeResponse(BaseModel):
    """Structured risk assessment returned by the API."""

    scan_id: int | None = None
    url: str
    domain: str
    page_title: str
    risk_score: int = Field(ge=0, le=100)
    risk_level: str
    findings: list[RiskFinding]
    recommendations: list[str]
    summary: str
    signals: PageSignals


class RiskReportItem(BaseModel):
    """Stored risk report record from SQLite."""

    id: int
    url: str
    domain: str
    page_title: str
    risk_score: int = Field(ge=0, le=100)
    risk_level: str
    findings: list[RiskFinding]
    signals: PageSignals
    summary: str
    created_at: str
    assessed_risk_score: int | None = None
    coverage_percent: float | None = None
    confidence_level: str | None = None
    score_source: str | None = None
    scorecard_level: str | None = None
    scorecard_color: str | None = None
    result_json: dict[str, Any] | None = None


class DomainRiskStat(BaseModel):
    """Top risky domain summary."""

    domain: str
    max_score: int
    scan_count: int


class RiskStatsSummary(BaseModel):
    """Aggregate risk report statistics."""

    total_scans: int
    average_risk_score: float
    high_risk_count: int
    risk_level_counts: dict[str, int]
    top_risky_domains: list[DomainRiskStat]


class RiskReportsResponse(BaseModel):
    """List of risk reports with aggregate statistics."""

    count: int
    stats: RiskStatsSummary
    reports: list[RiskReportItem]


class HistoryResponse(BaseModel):
    """Paginated history listing response (newest first)."""

    count: int
    total: int = 0
    limit: int = 30
    offset: int = 0
    has_more: bool = False
    items: list[RiskReportItem]


class DeleteResponse(BaseModel):
    """Single-record deletion response."""

    deleted: bool
    scan_id: int


class ClearResponse(BaseModel):
    """Bulk-clear deletion response."""

    cleared: bool
    deleted_count: int


class RuleDefinition(BaseModel):
    """Privacy risk rule metadata."""

    id: str
    category: str
    title: str
    severity: str
    weight: int
    patterns: list[str]
    description: str
    recommendation: str


class RulesResponse(BaseModel):
    """Active rules response."""

    count: int
    rules: list[RuleDefinition]


class PrivacyQARequest(BaseModel):
    """Input payload for the Privacy Q&A assistant."""

    question: str = Field(min_length=3, max_length=1000)
    policy_text: str | None = Field(default=None, max_length=100000)
    scan_id: int | None = Field(default=None, ge=1)

    @field_validator("question")
    @classmethod
    def question_must_not_be_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 3:
            raise ValueError("Question must contain at least 3 non-whitespace characters.")
        return cleaned


class PrivacyQAResponse(BaseModel):
    """Structured answer from the Privacy Q&A assistant."""

    question: str
    answer: str
    risk_context_used: bool
    matched_topics: list[str]
    suggested_actions: list[str]


class PolicySection(BaseModel):
    """A preserved section from an extracted privacy policy."""

    heading: str
    level: int = Field(ge=1, le=6)
    content: str


class PolicyExtractRequest(BaseModel):
    """Input payload for Privacy Policy link discovery and extraction."""

    url: str = Field(min_length=4, max_length=2048)
    policy_url: str | None = Field(default=None, max_length=2048)
    page_html: str | None = Field(default=None, max_length=500000)


class PolicyExtractResponse(BaseModel):
    """Result of extracting readable privacy policy text."""

    success: bool
    source_url: str
    page_title: str = ""
    sections: list[PolicySection] = Field(default_factory=list)
    readable_text: str = ""
    source_references: list[str] = Field(default_factory=list)
    error_message: str | None = None


class PolicyCategoryAnalysis(BaseModel):
    """Structured analysis for a single privacy policy dimension."""

    summary: str = ""
    risk_level: str = Field(default="Low", pattern="^(Low|Medium|High|Critical)$")
    findings: list[str] = Field(default_factory=list)
    excerpts: list[str] = Field(default_factory=list)


class LLMPolicyAnalysisRequest(BaseModel):
    """Input payload for local Qwen3 8B (Ollama) privacy policy analysis."""

    policy_text: str = Field(min_length=20, max_length=200000)
    url: str = Field(default="https://manual-input.local", max_length=2048)
    model: str = Field(default="qwen3:8b", min_length=2, max_length=100)
    chunk_size: int = Field(default=3500, ge=500, le=12000)

    @field_validator("policy_text")
    @classmethod
    def policy_text_must_not_be_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 20:
            raise ValueError("policy_text must contain at least 20 non-whitespace characters.")
        return cleaned


class LLMPolicyAnalysisResponse(BaseModel):
    """Validated structured JSON response from Qwen3 8B policy analysis."""

    success: bool
    model: str
    chunks_processed: int = Field(ge=0)
    overall_risk_level: str = Field(default="Low", pattern="^(Low|Medium|High|Critical)$")
    data_collection: PolicyCategoryAnalysis = Field(default_factory=PolicyCategoryAnalysis)
    data_sharing: PolicyCategoryAnalysis = Field(default_factory=PolicyCategoryAnalysis)
    data_retention: PolicyCategoryAnalysis = Field(default_factory=PolicyCategoryAnalysis)
    user_choices: PolicyCategoryAnalysis = Field(default_factory=PolicyCategoryAnalysis)
    error_message: str | None = None


class RiskWeights(BaseModel):
    """Configurable weights for the deterministic 0-100 privacy risk scorer."""

    advertising_tracking: int = Field(default=25, ge=0, le=100)
    third_party_sharing: int = Field(default=25, ge=0, le=100)
    sensitive_data_collection: int = Field(default=20, ge=0, le=100)
    location_collection: int = Field(default=15, ge=0, le=100)
    unclear_retention: int = Field(default=15, ge=0, le=100)


class DimensionScore(BaseModel):
    """Evidence-backed score breakdown for a single privacy dimension."""

    dimension: str
    label: str
    status: str = Field(pattern="^(detected|absent_disclosed|unknown)$")
    weight: int = Field(ge=0)
    points_awarded: int = Field(ge=0)
    evidence: list[str] = Field(default_factory=list)
    explanation: str
    has_conflict: bool = False
    risk_evidence: list[str] = Field(default_factory=list)
    safe_evidence: list[str] = Field(default_factory=list)
    matched_signal_count: int = Field(default=0, ge=0)
    sub_score: int = Field(default=0, ge=0, le=100)
    recommendation: str = ""
    sub_categories: list[str] = Field(default_factory=list)


class DeterministicScoreRequest(BaseModel):
    """Input payload for deterministic 0-100 privacy risk scoring."""

    text: str = Field(default="", max_length=200000)
    weights: RiskWeights | None = None


class DeterministicScoreResponse(BaseModel):
    """Deterministic prototype risk score with evidence, unknowns, and disclaimer."""

    risk_score: int = Field(ge=0, le=100)
    risk_level: str
    score_label: str
    is_legal_verdict: bool
    disclaimer: str
    weights_used: RiskWeights
    earned_weight: int = Field(ge=0)
    total_weight: int = Field(ge=0)
    unknown_count: int = Field(ge=0)
    unknown_dimensions: list[str] = Field(default_factory=list)
    dimensions: list[DimensionScore]
    summary: str
    scorecard_level: str = Field(
        default="LOW RISK",
        pattern="^(LOW RISK|MEDIUM RISK|HIGH RISK)$",
    )
    scorecard_color: str = Field(
        default="green",
        pattern="^(green|yellow|red)$",
    )
    scorecard_label: str = "LOW RISK (Green)"
    assessed_risk_score: int | None = Field(default=None, ge=0, le=100)
    assessed_weight: int = Field(default=0, ge=0)
    detected_count: int = Field(default=0, ge=0)
    disclosed_count: int = Field(default=0, ge=0)
    conflict_count: int = Field(default=0, ge=0)
    coverage_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    confidence_level: str = Field(
        default="insufficient_data",
        pattern="^(high|medium|low|insufficient_data)$",
    )
    score_source: str = Field(
        default="manual_text",
        pattern="^(privacy_policy|observed_text_fallback|manual_text)$",
    )
    scoring_version: str = "2.0.0"


SUPPORTED_EXPLANATION_LANGUAGES: tuple[str, ...] = (
    "english",
    "british_english",
    "american_english",
    "tamil",
    "tanglish",
    "kannada",
    "malayalam",
    "telugu",
)


class MultilingualExplanationItem(BaseModel):
    """Short, plain-language explanation in a single target language."""

    language: str
    language_label: str
    explanation: str


class MultilingualExplainRequest(BaseModel):
    """Input payload for multilingual Qwen3 policy explanations."""

    policy_excerpt: str = Field(min_length=10, max_length=10000)
    languages: list[str] = Field(
        default_factory=lambda: list(SUPPORTED_EXPLANATION_LANGUAGES),
        min_length=1,
    )
    model: str = Field(default="qwen3:8b", min_length=2, max_length=100)

    @field_validator("policy_excerpt")
    @classmethod
    def excerpt_must_not_be_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 10:
            raise ValueError("policy_excerpt must contain at least 10 non-whitespace characters.")
        return cleaned

    @field_validator("languages")
    @classmethod
    def validate_languages(cls, values: list[str]) -> list[str]:
        normalized: list[str] = []
        for lang in values:
            key = lang.strip().lower().replace(" ", "_")
            if key not in SUPPORTED_EXPLANATION_LANGUAGES:
                raise ValueError(
                    f"Unsupported language '{lang}'. Supported languages: {', '.join(SUPPORTED_EXPLANATION_LANGUAGES)}."
                )
            if key not in normalized:
                normalized.append(key)
        return normalized


class MultilingualExplainResponse(BaseModel):
    """Multilingual explanations paired with the original policy excerpt reference."""

    success: bool
    model: str
    original_excerpt: str
    explanations: list[MultilingualExplanationItem] = Field(default_factory=list)
    error_message: str | None = None


class RetrievedPolicySection(BaseModel):
    """A policy section retrieved via local FAISS similarity search."""

    heading: str
    excerpt: str
    similarity_score: float = Field(ge=0.0, le=1.0)


class PolicyQARequest(BaseModel):
    """Input payload for policy-grounded Q&A with local FAISS retrieval."""

    question: str = Field(min_length=3, max_length=1000)
    language: str = Field(default="english")
    policy_text: str | None = Field(default=None, max_length=200000)
    url: str | None = Field(default=None, max_length=2048)
    policy_url: str | None = Field(default=None, max_length=2048)
    top_k: int = Field(default=3, ge=1, le=10)
    use_llm: bool = True
    model: str = Field(default="qwen3:8b", min_length=2, max_length=100)

    @field_validator("question")
    @classmethod
    def policy_question_not_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 3:
            raise ValueError("question must contain at least 3 non-whitespace characters.")
        return cleaned

    @field_validator("language")
    @classmethod
    def validate_target_language(cls, value: str) -> str:
        key = value.strip().lower().replace(" ", "_")
        if key not in SUPPORTED_EXPLANATION_LANGUAGES:
            raise ValueError(
                f"Unsupported language '{value}'. Supported languages: {', '.join(SUPPORTED_EXPLANATION_LANGUAGES)}."
            )
        return key


class PolicyQAResponse(BaseModel):
    """Policy-grounded Q&A response with supporting excerpt and retrieval metadata."""

    success: bool
    question: str
    language: str
    language_label: str
    answered_from_policy: bool
    answer: str
    supporting_excerpt: str = ""
    source_url: str = ""
    retrieval_backend: str = "faiss"
    retrieved_sections: list[RetrievedPolicySection] = Field(default_factory=list)
    error_message: str | None = None


class UserPreferences(BaseModel):
    """User privacy preferences used by the consent recommendation agent."""

    risk_tolerance: str = Field(default="balanced", pattern="^(strict|balanced|permissive)$")
    reject_non_essential_by_default: bool = True
    block_third_party_sharing: bool = True
    block_location_tracking: bool = True
    require_explicit_approval: bool = True


class ObservedWebsiteBehaviour(BaseModel):
    """Direct DOM/network observations kept strictly separate from policy statements."""

    url: str
    consent_banner_detected: bool
    prechecked_boxes: int = Field(ge=0)
    missing_reject_all: bool
    hidden_settings: bool
    forced_overlay: bool
    third_party_scripts_count: int = Field(ge=0)
    has_privacy_policy_link: bool
    banner_action_available: str = Field(
        default="unknown",
        pattern="^(reject_all|manage_preferences|accept_only|none|unknown)$",
    )


class PolicyStatementsSummary(BaseModel):
    """What the extracted privacy policy states, kept separate from observed behaviour."""

    policy_extracted: bool
    policy_url: str = ""
    policy_findings: list[RiskFinding] = Field(default_factory=list)
    extraction_error: str | None = None


class ConsentRecommendation(BaseModel):
    """Recommended consent action requiring explicit user approval."""

    recommended_action: str = Field(
        pattern="^(reject_all|customize_preferences|accept_essential_only|manual_action_required|no_banner_detected)$"
    )
    reason: str
    requires_explicit_approval: bool = True
    auto_executed: bool = False
    can_auto_execute_on_approval: bool = False
    manual_guidance: str = ""


class AgentRunRequest(BaseModel):
    """Input payload for the 6-step ConsentGuard AI agent workflow."""

    url: str = Field(min_length=4, max_length=2048)
    page_title: str = Field(default="", max_length=512)
    observed_text: str = Field(default="", max_length=100000)
    signals: PageSignals = Field(default_factory=PageSignals)
    privacy_policy_url: str | None = Field(default=None, max_length=2048)
    page_html: str | None = Field(default=None, max_length=500000)
    banner_action_available: str = Field(
        default="unknown",
        pattern="^(reject_all|manage_preferences|accept_only|none|unknown)$",
    )
    skip_policy_fetch: bool = False


class AgentRunResponse(BaseModel):
    """Structured output of the 6-step agent workflow."""

    scan_id: int | None = None
    url: str
    domain: str
    observed_behaviour: ObservedWebsiteBehaviour
    policy_statements: PolicyStatementsSummary
    separation_note: str
    privacy_score: DeterministicScoreResponse
    preferences_checked: UserPreferences
    recommendation: ConsentRecommendation


class ScanSnapshotSummary(BaseModel):
    """Compact summary of a saved scan used in a two-scan comparison."""

    id: int
    url: str
    domain: str
    page_title: str = ""
    created_at: str
    risk_score: int = Field(ge=0, le=100)
    risk_level: str
    scorecard_level: str | None = None
    scorecard_color: str | None = None
    assessed_risk_score: int | None = Field(default=None, ge=0, le=100)
    coverage_percent: float | None = Field(default=None, ge=0.0, le=100.0)
    confidence_level: str | None = None
    score_source: str | None = None
    has_dimension_data: bool = False


class DimensionComparison(BaseModel):
    """Comparison result for a single privacy risk dimension."""

    dimension: str
    label: str
    change_type: str = Field(
        pattern=(
            "^(newly_detected|no_longer_detected|became_unspecified|"
            "newly_limited|unchanged_risk|unchanged_limited|"
            "still_unspecified|unavailable)$"
        )
    )
    previous_status: str | None = None
    latest_status: str | None = None
    previous_points: int | None = None
    latest_points: int | None = None
    points_delta: int | None = None
    has_conflict_previous: bool = False
    has_conflict_latest: bool = False
    conflict_change: str = Field(
        default="none",
        pattern="^(introduced|resolved|unchanged_conflict|none)$",
    )
    added_evidence: list[str] = Field(default_factory=list)
    removed_evidence: list[str] = Field(default_factory=list)
    added_sub_categories: list[str] = Field(default_factory=list)
    removed_sub_categories: list[str] = Field(default_factory=list)
    summary: str


class ScanComparisonResponse(BaseModel):
    """Structured comparison between two chronological scans of the same website."""

    domain: str
    previous_scan: ScanSnapshotSummary
    latest_scan: ScanSnapshotSummary
    score_delta: int
    risk_trend: str = Field(pattern="^(increased|decreased|unchanged)$")
    risk_trend_label: str
    assessed_score_delta: int | None = None
    coverage_delta: float | None = None
    confidence_changed: bool = False
    has_full_dimension_data: bool = False
    warnings: list[str] = Field(default_factory=list)
    newly_detected_dimensions: list[str] = Field(default_factory=list)
    no_longer_detected_dimensions: list[str] = Field(default_factory=list)
    became_unspecified_dimensions: list[str] = Field(default_factory=list)
    dimensions: list[DimensionComparison] = Field(default_factory=list)
    latest_recommendation: dict[str, Any] | None = None
    summary: str
