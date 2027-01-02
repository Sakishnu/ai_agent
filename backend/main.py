"""FastAPI application for ConsentGuard AI."""

from __future__ import annotations

from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

from backend import database
from backend.agent import run_agent_workflow
from backend.analyzer import analyze_consent, load_rules
from backend.compare import ComparisonValidationError, compare_scans
from backend.exporter import build_export_filename, generate_csv_report, generate_pdf_report
from backend.extractor import fetch_and_extract_policy
from backend.llm_analyzer import analyze_policy_with_ollama
from backend.multilingual import explain_policy_multilingual
from backend.policy_qa import answer_from_policy
from backend.scoring import score_privacy_policy
from backend.models import (
    AgentRunRequest,
    AgentRunResponse,
    AnalyzeRequest,
    AnalyzeResponse,
    ClearResponse,
    DeleteResponse,
    DeterministicScoreRequest,
    DeterministicScoreResponse,
    HealthResponse,
    HistoryResponse,
    LLMPolicyAnalysisRequest,
    LLMPolicyAnalysisResponse,
    MultilingualExplainRequest,
    MultilingualExplainResponse,
    PolicyExtractRequest,
    PolicyExtractResponse,
    PolicyQARequest,
    PolicyQAResponse,
    PrivacyQARequest,
    PrivacyQAResponse,
    RiskReportItem,
    RiskReportsResponse,
    RiskStatsSummary,
    RulesResponse,
    ScanComparisonResponse,
    UserPreferences,
)
from backend.qa import answer_privacy_question

APP_VERSION = "1.0.0"


@asynccontextmanager
async def lifespan(_: FastAPI):
    """Ensure SQLite database is initialized on startup."""
    database.init_db()
    yield


app = FastAPI(
    title="ConsentGuard AI",
    description="Intelligent Digital Consent & Privacy Risk Detection Agent API",
    version=APP_VERSION,
    lifespan=lifespan,
)

# Allow local Chrome extension and localhost origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    _request: Request, exc: RequestValidationError
) -> JSONResponse:
    """Return clear, readable validation error messages for invalid payloads."""
    errors = []
    for err in exc.errors():
        loc = " -> ".join(str(part) for part in err.get("loc", []))
        msg = err.get("msg", "Invalid value")
        errors.append(f"{loc}: {msg}" if loc else msg)
    return JSONResponse(
        status_code=422,
        content={
            "error": "Validation Error",
            "message": "The request payload failed validation. " + "; ".join(errors),
            "details": jsonable_encoder(exc.errors()),
        },
    )


@app.get("/health", response_model=HealthResponse)
def health_check() -> HealthResponse:
    """Health check endpoint for extension connectivity."""
    return HealthResponse(status="ok", service="ConsentGuard AI", version=APP_VERSION)


@app.post("/api/analyze", response_model=AnalyzeResponse)
def analyze_endpoint(payload: AnalyzeRequest) -> AnalyzeResponse:
    """Analyze webpage consent text and DOM signals, optionally saving to SQLite."""
    if not payload.text.strip() and not payload.signals.consent_banner_detected:
        raise HTTPException(
            status_code=400,
            detail=(
                "Provide non-empty consent/policy 'text' or set "
                "'signals.consent_banner_detected' to true."
            ),
        )

    result = analyze_consent(payload)
    if payload.save_to_history:
        scan_id = database.save_scan(
            url=result.url,
            domain=result.domain,
            page_title=result.page_title,
            risk_score=result.risk_score,
            risk_level=result.risk_level,
            findings=[f.model_dump() for f in result.findings],
            signals=result.signals.model_dump(),
            summary=result.summary,
        )
        result.scan_id = scan_id
    return result


@app.get("/api/reports", response_model=RiskReportsResponse)
def reports_endpoint(
    limit: int = Query(default=30, ge=1, le=200),
    domain: str | None = Query(default=None),
) -> RiskReportsResponse:
    """Return stored risk reports along with aggregate risk statistics."""
    reports = database.get_history(limit=limit, domain=domain)
    stats = database.get_stats()
    return RiskReportsResponse(
        count=len(reports),
        stats=RiskStatsSummary(**stats),
        reports=[RiskReportItem(**item) for item in reports],
    )


@app.get("/api/reports/{scan_id}", response_model=RiskReportItem)
def report_detail_endpoint(scan_id: int) -> RiskReportItem:
    """Retrieve a single detailed risk report by scan ID."""
    record = database.get_scan_by_id(scan_id)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail=f"Risk report with scan_id={scan_id} was not found.",
        )
    return RiskReportItem(**record)


@app.post("/api/qa", response_model=PrivacyQAResponse)
def privacy_qa_endpoint(payload: PrivacyQARequest) -> PrivacyQAResponse:
    """Answer privacy and consent questions using local rules and optional scan/policy context."""
    stored_scan = None
    if payload.scan_id is not None:
        stored_scan = database.get_scan_by_id(payload.scan_id)
        if stored_scan is None:
            raise HTTPException(
                status_code=404,
                detail=f"Cannot answer using scan_id={payload.scan_id}: risk report not found.",
            )

    return answer_privacy_question(
        question=payload.question,
        policy_text=payload.policy_text,
        stored_scan=stored_scan,
    )


@app.post("/api/extract-policy", response_model=PolicyExtractResponse)
def extract_policy_endpoint(payload: PolicyExtractRequest) -> PolicyExtractResponse:
    """Identify a site's Privacy Policy link and extract clean, section-preserved text."""
    result = fetch_and_extract_policy(
        url=payload.url,
        page_html=payload.page_html,
        policy_url=payload.policy_url,
    )
    return PolicyExtractResponse(**result)


@app.post("/api/analyze-llm", response_model=LLMPolicyAnalysisResponse)
def analyze_llm_endpoint(payload: LLMPolicyAnalysisRequest) -> LLMPolicyAnalysisResponse:
    """Analyze privacy policy text in chunks using local Qwen3 8B via Ollama."""
    return analyze_policy_with_ollama(
        policy_text=payload.policy_text,
        model=payload.model,
        chunk_size=payload.chunk_size,
    )


@app.post("/api/score", response_model=DeterministicScoreResponse)
def deterministic_score_endpoint(
    payload: DeterministicScoreRequest,
) -> DeterministicScoreResponse:
    """Compute a deterministic 0-100 prototype privacy risk score with evidence and unknowns."""
    return score_privacy_policy(
        text=payload.text,
        weights=payload.weights,
        score_source="manual_text",
    )


@app.post("/api/explain-multilingual", response_model=MultilingualExplainResponse)
def explain_multilingual_endpoint(
    payload: MultilingualExplainRequest,
) -> MultilingualExplainResponse:
    """Generate short, meaning-preserving explanations in English, UK/US English, Tamil, Tanglish, Kannada, Malayalam, and Telugu."""
    return explain_policy_multilingual(
        policy_excerpt=payload.policy_excerpt,
        languages=payload.languages,
        model=payload.model,
    )


@app.post("/api/policy-qa", response_model=PolicyQAResponse)
def policy_qa_endpoint(payload: PolicyQARequest) -> PolicyQAResponse:
    """Retrieve relevant policy sections via FAISS and answer in the selected language."""
    return answer_from_policy(
        question=payload.question,
        language=payload.language,
        policy_text=payload.policy_text,
        url=payload.url,
        policy_url=payload.policy_url,
        top_k=payload.top_k,
        use_llm=payload.use_llm,
        model=payload.model,
    )


@app.get("/api/preferences", response_model=UserPreferences)
def get_preferences_endpoint() -> UserPreferences:
    """Retrieve stored user privacy preferences."""
    return UserPreferences(**database.get_preferences())


@app.put("/api/preferences", response_model=UserPreferences)
def update_preferences_endpoint(payload: UserPreferences) -> UserPreferences:
    """Update user privacy preferences in SQLite."""
    saved = database.save_preferences(
        risk_tolerance=payload.risk_tolerance,
        reject_non_essential_by_default=payload.reject_non_essential_by_default,
        block_third_party_sharing=payload.block_third_party_sharing,
        block_location_tracking=payload.block_location_tracking,
    )
    return UserPreferences(**saved)


@app.post("/api/agent/run", response_model=AgentRunResponse)
def agent_run_endpoint(payload: AgentRunRequest) -> AgentRunResponse:
    """Run the 6-step ConsentGuard AI agent workflow without auto-executing consent."""
    result = run_agent_workflow(payload)
    # Persist only successfully completed, assessed scans (never failed fetches or 0% unassessed).
    ps = result.privacy_score
    pol = result.policy_statements
    is_completed = (
        pol.extraction_error is None
        and (pol.policy_extracted or ps.coverage_percent > 0)
        and ps.coverage_percent > 0
    )
    if is_completed:
        obs = result.observed_behaviour
        payload_dict = result.model_dump()
        scan_id = database.save_scan(
            url=result.url,
            domain=result.domain,
            page_title=payload.page_title,
            risk_score=ps.risk_score,
            risk_level=ps.risk_level,
            findings=[f.model_dump() for f in pol.policy_findings],
            signals={
                "prechecked_boxes": obs.prechecked_boxes,
                "missing_reject_all": obs.missing_reject_all,
                "hidden_settings": obs.hidden_settings,
                "forced_overlay": obs.forced_overlay,
                "third_party_scripts_count": obs.third_party_scripts_count,
                "has_privacy_policy_link": obs.has_privacy_policy_link,
                "consent_banner_detected": obs.consent_banner_detected,
            },
            summary=ps.summary,
            assessed_risk_score=ps.assessed_risk_score,
            coverage_percent=ps.coverage_percent,
            confidence_level=ps.confidence_level,
            score_source=ps.score_source,
            scorecard_level=ps.scorecard_level,
            scorecard_color=ps.scorecard_color,
            result_payload=payload_dict,
        )
        result.scan_id = scan_id
    return result


@app.get("/api/history", response_model=HistoryResponse)
def history_endpoint(
    limit: int = Query(default=30, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    domain: str | None = Query(default=None),
) -> HistoryResponse:
    """Retrieve recent consent risk scans from SQLite with pagination (newest first)."""
    total = database.count_history(domain=domain)
    items = database.get_history(limit=limit, offset=offset, domain=domain)
    return HistoryResponse(
        count=len(items),
        total=total,
        limit=limit,
        offset=offset,
        has_more=(offset + len(items)) < total,
        items=[RiskReportItem(**item) for item in items],
    )


@app.get("/api/history/compare", response_model=ScanComparisonResponse)
def compare_history_endpoint(
    previous_id: int = Query(..., ge=1),
    latest_id: int = Query(..., ge=1),
) -> ScanComparisonResponse:
    """Compare two saved scans of the same website, ordered chronologically."""
    if previous_id == latest_id:
        raise HTTPException(
            status_code=400,
            detail="Select two different scans to compare.",
        )

    scan_a = database.get_scan_by_id(previous_id)
    if scan_a is None:
        raise HTTPException(
            status_code=404,
            detail=f"Scan record with scan_id={previous_id} was not found.",
        )

    scan_b = database.get_scan_by_id(latest_id)
    if scan_b is None:
        raise HTTPException(
            status_code=404,
            detail=f"Scan record with scan_id={latest_id} was not found.",
        )

    try:
        return compare_scans(scan_a, scan_b)
    except ComparisonValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/history/{scan_id}/export/pdf")
def export_history_pdf(scan_id: int) -> Response:
    """Export a saved scan record as a downloadable PDF privacy risk report."""
    record = database.get_scan_by_id(scan_id)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail=f"Scan record with scan_id={scan_id} was not found.",
        )
    pdf_bytes = generate_pdf_report(record)
    filename = build_export_filename(record, "pdf")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@app.get("/api/history/{scan_id}/export/csv")
def export_history_csv(scan_id: int) -> Response:
    """Export structured category-level findings for a saved scan as CSV."""
    record = database.get_scan_by_id(scan_id)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail=f"Scan record with scan_id={scan_id} was not found.",
        )
    csv_text = generate_csv_report(record)
    filename = build_export_filename(record, "csv")
    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@app.get("/api/history/{scan_id}", response_model=RiskReportItem)
def history_detail_endpoint(scan_id: int) -> RiskReportItem:
    """Retrieve the complete saved scan result for a single scan ID."""
    record = database.get_scan_by_id(scan_id)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail=f"Scan record with scan_id={scan_id} was not found.",
        )
    return RiskReportItem(**record)


@app.delete("/api/history/{scan_id}", response_model=DeleteResponse)
def delete_history_item(scan_id: int) -> DeleteResponse:
    """Delete a single scan record."""
    deleted = database.delete_scan(scan_id)
    if not deleted:
        raise HTTPException(
            status_code=404,
            detail=f"Scan record with scan_id={scan_id} was not found.",
        )
    return DeleteResponse(deleted=True, scan_id=scan_id)


@app.delete("/api/history", response_model=ClearResponse)
def clear_history_endpoint() -> ClearResponse:
    """Clear all stored scan history."""
    deleted_count = database.clear_history()
    return ClearResponse(cleared=True, deleted_count=deleted_count)


@app.get("/api/stats", response_model=RiskStatsSummary)
def stats_endpoint() -> RiskStatsSummary:
    """Return aggregate privacy risk statistics."""
    return RiskStatsSummary(**database.get_stats())


@app.get("/api/rules", response_model=RulesResponse)
def rules_endpoint() -> RulesResponse:
    """Return active privacy risk detection rules."""
    rules = load_rules()
    return RulesResponse(count=len(rules), rules=rules)


if __name__ == "__main__":
    uvicorn.run("backend.main:app", host="127.0.0.1", port=8000, reload=False)
