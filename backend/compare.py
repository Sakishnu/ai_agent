"""Deterministic scan comparison logic for ConsentGuard AI (Phase 4.3)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

from backend.models import (
    DimensionComparison,
    ScanComparisonResponse,
    ScanSnapshotSummary,
)

FIVE_DIMENSIONS: tuple[tuple[str, str], ...] = (
    ("advertising_tracking", "Advertising Tracking"),
    ("third_party_sharing", "Third-Party Data Sharing"),
    ("sensitive_data_collection", "Sensitive Data Collection"),
    ("location_collection", "Location Collection"),
    ("unclear_retention", "Unclear Data Retention"),
)

_SOURCE_LABELS: dict[str, str] = {
    "privacy_policy": "Privacy policy",
    "observed_text_fallback": "Page text (fallback)",
    "manual_text": "Manual text",
}


class ComparisonValidationError(ValueError):
    """Raised when two scans cannot validly be compared."""


def normalize_domain(domain: str | None, url: str | None = None) -> str:
    """Normalize a hostname for same-website comparison.

    Lowercases, strips trailing dots/ports, and strips a single leading ``www.``.
    Distinct subdomains (e.g. ``shop.example.com`` vs ``blog.example.com``) remain distinct.
    """
    raw = (domain or "").strip().lower()
    if not raw and url:
        try:
            raw = (urlparse(url).hostname or "").strip().lower()
        except Exception:
            raw = ""
    if raw.startswith("http://") or raw.startswith("https://"):
        try:
            raw = (urlparse(raw).hostname or "").strip().lower()
        except Exception:
            pass
    # Strip port on non-IPv6 hostnames.
    if ":" in raw and not raw.startswith("["):
        raw = raw.split(":", 1)[0]
    raw = raw.rstrip(".")
    if raw.startswith("www.") and len(raw) > 4:
        raw = raw[4:]
    return raw


def _parse_created_at(value: str | None) -> datetime:
    if not value:
        return datetime.min.replace(tzinfo=timezone.utc)
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)


def _chronological_key(scan: dict[str, Any]) -> tuple[datetime, int]:
    return (_parse_created_at(scan.get("created_at")), int(scan.get("id") or 0))


def _extract_dimensions_map(scan: dict[str, Any]) -> dict[str, dict[str, Any]] | None:
    """Return a mapping of dimension key -> dict if full scorecard dimensions exist."""
    result_json = scan.get("result_json")
    if not isinstance(result_json, dict):
        return None
    privacy_score = result_json.get("privacy_score")
    if not isinstance(privacy_score, dict):
        return None
    raw_dims = privacy_score.get("dimensions")
    if not isinstance(raw_dims, list) or not raw_dims:
        return None

    dim_map: dict[str, dict[str, Any]] = {}
    for item in raw_dims:
        if isinstance(item, dict) and isinstance(item.get("dimension"), str):
            dim_map[item["dimension"]] = item
    return dim_map if dim_map else None


def _build_snapshot(scan: dict[str, Any], has_dimension_data: bool) -> ScanSnapshotSummary:
    result_json = scan.get("result_json") if isinstance(scan.get("result_json"), dict) else {}
    ps = result_json.get("privacy_score") if isinstance(result_json.get("privacy_score"), dict) else {}

    assessed = scan.get("assessed_risk_score")
    if assessed is None and isinstance(ps.get("assessed_risk_score"), int):
        assessed = ps.get("assessed_risk_score")

    coverage = scan.get("coverage_percent")
    if coverage is None and isinstance(ps.get("coverage_percent"), (int, float)):
        coverage = float(ps.get("coverage_percent"))

    confidence = scan.get("confidence_level") or ps.get("confidence_level")
    score_source = scan.get("score_source") or ps.get("score_source")
    scorecard_level = scan.get("scorecard_level") or ps.get("scorecard_level")
    scorecard_color = scan.get("scorecard_color") or ps.get("scorecard_color")

    return ScanSnapshotSummary(
        id=int(scan["id"]),
        url=str(scan.get("url") or ""),
        domain=str(scan.get("domain") or ""),
        page_title=str(scan.get("page_title") or ""),
        created_at=str(scan.get("created_at") or ""),
        risk_score=int(scan.get("risk_score") or 0),
        risk_level=str(scan.get("risk_level") or ""),
        scorecard_level=scorecard_level,
        scorecard_color=scorecard_color,
        assessed_risk_score=int(assessed) if isinstance(assessed, int) and not isinstance(assessed, bool) else None,
        coverage_percent=round(float(coverage), 1) if isinstance(coverage, (int, float)) else None,
        confidence_level=confidence,
        score_source=score_source,
        has_dimension_data=has_dimension_data,
    )


def _norm_text(value: str) -> str:
    return " ".join(str(value).strip().split()).lower()


def _unique_list(values: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for raw in values:
        text = str(raw).strip()
        if not text:
            continue
        key = _norm_text(text)
        if key not in seen:
            seen.add(key)
            out.append(text)
    return out


def _collect_dimension_evidence(dim: dict[str, Any]) -> list[str]:
    items: list[str] = []
    for field in ("evidence", "risk_evidence", "safe_evidence"):
        raw = dim.get(field)
        if isinstance(raw, list):
            items.extend(str(x) for x in raw if x)
    return _unique_list(items)


def _diff_lists(previous: list[str], latest: list[str]) -> tuple[list[str], list[str]]:
    prev_keys = {_norm_text(x) for x in previous}
    latest_keys = {_norm_text(x) for x in latest}
    added = [x for x in latest if _norm_text(x) not in prev_keys]
    removed = [x for x in previous if _norm_text(x) not in latest_keys]
    return added, removed


def _classify_conflict_change(prev_conflict: bool, latest_conflict: bool) -> str:
    if not prev_conflict and latest_conflict:
        return "introduced"
    if prev_conflict and not latest_conflict:
        return "resolved"
    if prev_conflict and latest_conflict:
        return "unchanged_conflict"
    return "none"


def _compare_single_dimension(
    dim_key: str,
    default_label: str,
    prev_dim: dict[str, Any] | None,
    latest_dim: dict[str, Any] | None,
    has_both_maps: bool,
) -> DimensionComparison:
    if not has_both_maps or prev_dim is None or latest_dim is None:
        label = (
            (latest_dim or {}).get("label")
            or (prev_dim or {}).get("label")
            or default_label
        )
        return DimensionComparison(
            dimension=dim_key,
            label=str(label),
            change_type="unavailable",
            previous_status=str(prev_dim.get("status")) if isinstance(prev_dim, dict) and prev_dim.get("status") else None,
            latest_status=str(latest_dim.get("status")) if isinstance(latest_dim, dict) and latest_dim.get("status") else None,
            previous_points=int(prev_dim["points_awarded"]) if isinstance(prev_dim, dict) and isinstance(prev_dim.get("points_awarded"), int) else None,
            latest_points=int(latest_dim["points_awarded"]) if isinstance(latest_dim, dict) and isinstance(latest_dim.get("points_awarded"), int) else None,
            points_delta=None,
            has_conflict_previous=bool(prev_dim.get("has_conflict")) if isinstance(prev_dim, dict) else False,
            has_conflict_latest=bool(latest_dim.get("has_conflict")) if isinstance(latest_dim, dict) else False,
            conflict_change="none",
            added_evidence=[],
            removed_evidence=[],
            added_sub_categories=[],
            removed_sub_categories=[],
            summary="Detailed dimension comparison is unavailable because at least one scan lacks complete scorecard data.",
        )

    label = str(latest_dim.get("label") or prev_dim.get("label") or default_label)
    prev_status = str(prev_dim.get("status") or "unknown")
    latest_status = str(latest_dim.get("status") or "unknown")
    prev_points = int(prev_dim.get("points_awarded") or 0)
    latest_points = int(latest_dim.get("points_awarded") or 0)
    points_delta = latest_points - prev_points

    prev_conflict = bool(prev_dim.get("has_conflict"))
    latest_conflict = bool(latest_dim.get("has_conflict"))
    conflict_change = _classify_conflict_change(prev_conflict, latest_conflict)

    prev_evidence = _collect_dimension_evidence(prev_dim)
    latest_evidence = _collect_dimension_evidence(latest_dim)
    added_evidence, removed_evidence = _diff_lists(prev_evidence, latest_evidence)

    prev_subcats = _unique_list(list(prev_dim.get("sub_categories") or []))
    latest_subcats = _unique_list(list(latest_dim.get("sub_categories") or []))
    added_subcats, removed_subcats = _diff_lists(prev_subcats, latest_subcats)

    if prev_status == "unknown" and latest_status == "detected":
        change_type = "newly_detected"
        summary = "Newly detected (previously not specified — not confirmed absent before)."
    elif prev_status == "absent_disclosed" and latest_status == "detected":
        change_type = "newly_detected"
        summary = "Newly detected (previously explicitly limited in disclosed text)."
    elif prev_status == "detected" and latest_status == "absent_disclosed":
        change_type = "no_longer_detected"
        summary = "No longer detected — latest disclosed text explicitly limits this practice."
    elif prev_status == "detected" and latest_status == "unknown":
        change_type = "became_unspecified"
        summary = "Became unspecified in the latest scan — missing information does not confirm this risk was removed."
    elif prev_status == "absent_disclosed" and latest_status == "unknown":
        change_type = "became_unspecified"
        summary = "Became unspecified in the latest scan — prior limiting disclosure was not found."
    elif prev_status == "unknown" and latest_status == "absent_disclosed":
        change_type = "newly_limited"
        summary = "Explicitly limited in the latest disclosed text (previously not specified)."
    elif prev_status == "detected" and latest_status == "detected":
        change_type = "unchanged_risk"
        if added_evidence or removed_evidence or added_subcats or removed_subcats:
            summary = "Still detected, with updated policy wording or subcategories."
        else:
            summary = "Remains detected across both scans."
    elif prev_status == "absent_disclosed" and latest_status == "absent_disclosed":
        change_type = "unchanged_limited"
        summary = "Remains explicitly limited in both scans."
    else:
        change_type = "still_unspecified"
        summary = "Remains not specified in both scans (not verified safe)."

    if conflict_change == "introduced":
        summary += " Conflicting statements appeared in the latest scan."
    elif conflict_change == "resolved":
        summary += " Previously noted conflicting statements are no longer present in the latest text."
    elif conflict_change == "unchanged_conflict":
        summary += " Conflicting statements remain in both scans."

    return DimensionComparison(
        dimension=dim_key,
        label=label,
        change_type=change_type,
        previous_status=prev_status,
        latest_status=latest_status,
        previous_points=prev_points,
        latest_points=latest_points,
        points_delta=points_delta,
        has_conflict_previous=prev_conflict,
        has_conflict_latest=latest_conflict,
        conflict_change=conflict_change,
        added_evidence=added_evidence,
        removed_evidence=removed_evidence,
        added_sub_categories=added_subcats,
        removed_sub_categories=removed_subcats,
        summary=summary,
    )


def compare_scans(scan_a: dict[str, Any], scan_b: dict[str, Any]) -> ScanComparisonResponse:
    """Compare two stored scans belonging to the same normalized domain."""
    if int(scan_a["id"]) == int(scan_b["id"]):
        raise ComparisonValidationError("Select two different scans to compare.")

    domain_a = normalize_domain(scan_a.get("domain"), scan_a.get("url"))
    domain_b = normalize_domain(scan_b.get("domain"), scan_b.get("url"))
    if not domain_a or not domain_b or domain_a != domain_b:
        raise ComparisonValidationError(
            f"Cannot compare scans from different websites ({scan_a.get('domain')} vs {scan_b.get('domain')})."
        )

    if _chronological_key(scan_a) <= _chronological_key(scan_b):
        previous_raw, latest_raw = scan_a, scan_b
    else:
        previous_raw, latest_raw = scan_b, scan_a

    prev_dims_map = _extract_dimensions_map(previous_raw)
    latest_dims_map = _extract_dimensions_map(latest_raw)
    has_full_data = prev_dims_map is not None and latest_dims_map is not None

    prev_snap = _build_snapshot(previous_raw, prev_dims_map is not None)
    latest_snap = _build_snapshot(latest_raw, latest_dims_map is not None)

    score_delta = latest_snap.risk_score - prev_snap.risk_score
    if score_delta > 0:
        risk_trend = "increased"
        risk_trend_label = f"Risk Increased (+{score_delta})"
    elif score_delta < 0:
        risk_trend = "decreased"
        risk_trend_label = f"Risk Decreased ({score_delta})"
    else:
        risk_trend = "unchanged"
        risk_trend_label = "Risk Unchanged (0)"

    assessed_delta: int | None = None
    if prev_snap.assessed_risk_score is not None and latest_snap.assessed_risk_score is not None:
        assessed_delta = latest_snap.assessed_risk_score - prev_snap.assessed_risk_score

    coverage_delta: float | None = None
    if prev_snap.coverage_percent is not None and latest_snap.coverage_percent is not None:
        coverage_delta = round(latest_snap.coverage_percent - prev_snap.coverage_percent, 1)

    warnings: list[str] = []
    if not has_full_data:
        missing_which: list[str] = []
        if not prev_snap.has_dimension_data:
            missing_which.append(f"previous scan #{prev_snap.id}")
        if not latest_snap.has_dimension_data:
            missing_which.append(f"latest scan #{latest_snap.id}")
        warnings.append(
            f"Incomplete historical scorecard data for {', '.join(missing_which)}. "
            "Only overall scores and dates are compared; dimension statuses were not fabricated."
        )

    if prev_snap.score_source and latest_snap.score_source and prev_snap.score_source != latest_snap.score_source:
        prev_src_label = _SOURCE_LABELS.get(prev_snap.score_source, prev_snap.score_source)
        latest_src_label = _SOURCE_LABELS.get(latest_snap.score_source, latest_snap.score_source)
        warnings.append(
            f"Different score sources were compared ({prev_src_label} vs {latest_src_label}). "
            "Differences may reflect source coverage rather than policy changes."
        )

    if coverage_delta is not None and coverage_delta < 0:
        warnings.append(
            f"Coverage decreased from {prev_snap.coverage_percent:g}% to {latest_snap.coverage_percent:g}%. "
            "A lower score does not confirm improved privacy when fewer disclosures were analysed."
        )

    if (
        prev_snap.confidence_level
        and latest_snap.confidence_level
        and prev_snap.confidence_level != latest_snap.confidence_level
        and latest_snap.confidence_level in {"low", "insufficient_data"}
    ):
        warnings.append(
            f"Confidence dropped from {prev_snap.confidence_level} to {latest_snap.confidence_level} in the latest scan."
        )

    comparisons: list[DimensionComparison] = []
    newly_detected: list[str] = []
    no_longer_detected: list[str] = []
    became_unspecified: list[str] = []

    for dim_key, default_label in FIVE_DIMENSIONS:
        p_dim = prev_dims_map.get(dim_key) if prev_dims_map is not None else None
        l_dim = latest_dims_map.get(dim_key) if latest_dims_map is not None else None
        comp = _compare_single_dimension(dim_key, default_label, p_dim, l_dim, has_full_data)
        comparisons.append(comp)
        if comp.change_type == "newly_detected":
            newly_detected.append(dim_key)
        elif comp.change_type == "no_longer_detected":
            no_longer_detected.append(dim_key)
        elif comp.change_type == "became_unspecified":
            became_unspecified.append(dim_key)

    latest_result_json = (
        latest_raw.get("result_json") if isinstance(latest_raw.get("result_json"), dict) else {}
    )
    latest_rec = latest_result_json.get("recommendation")
    if not isinstance(latest_rec, dict):
        latest_rec = None

    # Build concise, careful summary (never equate lower score with verified better privacy).
    if score_delta > 0:
        summary_parts = [
            f"Overall prototype risk score increased by {score_delta} points ({prev_snap.risk_score} → {latest_snap.risk_score})."
        ]
    elif score_delta < 0:
        summary_parts = [
            f"Overall prototype risk score decreased by {abs(score_delta)} points ({prev_snap.risk_score} → {latest_snap.risk_score})."
        ]
        if coverage_delta is not None and coverage_delta < 0:
            summary_parts.append("Coverage also fell, so this does not confirm improved privacy.")
        elif became_unspecified:
            summary_parts.append(
                f"{len(became_unspecified)} category/categories became unspecified rather than explicitly limited."
            )
    else:
        summary_parts = [
            f"Overall prototype risk score remained unchanged at {latest_snap.risk_score}/100."
        ]

    if coverage_delta is not None and coverage_delta != 0:
        summary_parts.append(
            f"Coverage changed from {prev_snap.coverage_percent:g}% to {latest_snap.coverage_percent:g}%."
        )
    if not has_full_data:
        summary_parts.append("Full category comparison is unavailable for legacy scan data.")

    return ScanComparisonResponse(
        domain=domain_a,
        previous_scan=prev_snap,
        latest_scan=latest_snap,
        score_delta=score_delta,
        risk_trend=risk_trend,
        risk_trend_label=risk_trend_label,
        assessed_score_delta=assessed_delta,
        coverage_delta=coverage_delta,
        confidence_changed=(
            prev_snap.confidence_level != latest_snap.confidence_level
            if prev_snap.confidence_level is not None or latest_snap.confidence_level is not None
            else False
        ),
        has_full_dimension_data=has_full_data,
        warnings=warnings,
        newly_detected_dimensions=newly_detected,
        no_longer_detected_dimensions=no_longer_detected,
        became_unspecified_dimensions=became_unspecified,
        dimensions=comparisons,
        latest_recommendation=latest_rec,
        summary=" ".join(summary_parts),
    )
