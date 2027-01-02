"""Exportable PDF and CSV privacy report generator for ConsentGuard AI (Phase 4.4).

Uses only the Python standard library (zero extra dependencies) to produce:
- Clean, multi-page, standards-compliant PDF 1.4 reports styled with the ConsentGuard AI
  visual identity (dark navy header, cyan accent, green/yellow/red risk badges).
- Structured, formula-injection-safe CSV exports of category-level findings.
"""

from __future__ import annotations

import csv
import io
import re
import textwrap
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

PROTOTYPE_DISCLAIMER = (
    "Prototype estimate only -- this automated report is for informational awareness "
    "and is not a legal compliance verdict or legal advice. Missing disclosures are "
    "not evidence of safety."
)

SEPARATION_NOTICE = (
    "Privacy-policy disclosures and observed website behaviour (such as banner controls "
    "or third-party script counts) are reported separately. Script presence alone does "
    "not prove personal data sharing or a policy violation."
)

# Unicode -> ASCII/WinAnsi safe replacements for core PDF Type1 Helvetica fonts.
_TEXT_REPLACEMENTS: tuple[tuple[str, str], ...] = (
    ("\u2014", " -- "),
    ("\u2013", "-"),
    ("\u2018", "'"),
    ("\u2019", "'"),
    ("\u201c", '"'),
    ("\u201d", '"'),
    ("\u2022", "*"),
    ("\u2026", "..."),
    ("\u2192", "->"),
    ("\u2190", "<-"),
    ("\u26a0", "[!]"),
    ("\u2713", "[OK]"),
    ("\u25b2", "[!]"),
    ("\u25bc", "[v]"),
    ("\u00d7", "x"),
    ("\u00a0", " "),
)

_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")

_CONFIDENCE_LABELS = {
    "high": "High",
    "medium": "Medium",
    "low": "Low",
    "insufficient_data": "Insufficient data",
}

_SOURCE_LABELS = {
    "privacy_policy": "Privacy policy",
    "observed_text_fallback": "Page text (fallback)",
    "manual_text": "Manual text",
}

_STATUS_LABELS = {
    "detected": "Risk Found",
    "absent_disclosed": "Limited (Disclosed)",
    "unknown": "Not Specified",
}

# Colors normalized 0..1 for PDF RGB operators.
_COLOR_NAVY_DARK = (0.027, 0.047, 0.094)     # #070c18
_COLOR_NAVY_MID = (0.051, 0.086, 0.161)      # #0d1629
_COLOR_CYAN = (0.133, 0.827, 0.933)          # #22d3ee
_COLOR_TEXT_DARK = (0.059, 0.090, 0.165)     # #0f172a
_COLOR_TEXT_MUTED = (0.278, 0.333, 0.412)    # #475569
_COLOR_CARD_BG = (0.973, 0.980, 0.988)       # #f8fafc
_COLOR_CARD_BORDER = (0.796, 0.835, 0.882)   # #cbd5e1
_COLOR_WHITE = (1.0, 1.0, 1.0)
_COLOR_GREEN = (0.086, 0.639, 0.290)         # #16a34a
_COLOR_GREEN_BG = (0.925, 0.992, 0.957)      # #ecfdf4
_COLOR_YELLOW = (0.792, 0.541, 0.016)        # #ca8a04
_COLOR_YELLOW_BG = (0.996, 0.976, 0.902)     # #fef9e6
_COLOR_RED = (0.863, 0.149, 0.149)           # #dc2626
_COLOR_RED_BG = (0.996, 0.949, 0.949)        # #fef2f2
_COLOR_SLATE = (0.392, 0.455, 0.545)         # #64748b
_COLOR_SLATE_BG = (0.945, 0.961, 0.976)      # #f1f5f9


def _sanitize_text(value: Any) -> str:
    """Normalize arbitrary text safely, stripping control characters."""
    if value is None:
        return ""
    text = str(value)
    for src, dst in _TEXT_REPLACEMENTS:
        text = text.replace(src, dst)
    # Remove ASCII control characters except tab/newline, collapse whitespace gently.
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    text = re.sub(r"[ \t\r\n]+", " ", text).strip()
    return text


def _pdf_safe(value: Any) -> str:
    """Convert text to Latin-1-safe, escaped PDF literal string content."""
    clean = _sanitize_text(value)
    latin = clean.encode("latin-1", errors="replace").decode("latin-1")
    return latin.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _sanitize_url(value: Any) -> str:
    """Allow only clean http/https URLs in exported source references."""
    raw = _sanitize_text(value)
    if not raw:
        return ""
    try:
        parsed = urlparse(raw)
        if parsed.scheme in {"http", "https"} and parsed.netloc:
            return raw
    except Exception:
        pass
    return ""


def _csv_safe(value: Any) -> str:
    """Sanitize a cell value and neutralize CSV formula injection."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    clean = _sanitize_text(value)
    if clean.startswith(_CSV_FORMULA_PREFIXES):
        return "'" + clean
    return clean


def _format_display_date(raw_iso: Any) -> str:
    text = _sanitize_text(raw_iso)
    if not text:
        return "Unknown date"
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    except ValueError:
        return text


def build_export_filename(scan: dict[str, Any], ext: str) -> str:
    """Build a safe ASCII filename without path separators or header characters."""
    clean_ext = ext.lstrip(".").lower()
    domain = _sanitize_text(scan.get("domain") or "website").lower()
    domain = domain.removeprefix("www.")
    slug = re.sub(r"[^a-z0-9]+", "-", domain).strip("-") or "website"
    slug = slug[:48]
    scan_id = scan.get("id")
    if isinstance(scan_id, int):
        return f"consentguard-{slug}-scan-{scan_id}.{clean_ext}"
    return f"consentguard-{slug}-report.{clean_ext}"


def build_report_data(scan: dict[str, Any]) -> dict[str, Any]:
    """Normalize a stored scan record into a safe, export-ready report structure.

    Preserves legacy records strictly without fabricating missing dimension data.
    Never exposes raw page HTML.
    """
    result_json = scan.get("result_json") if isinstance(scan.get("result_json"), dict) else {}
    ps = result_json.get("privacy_score") if isinstance(result_json.get("privacy_score"), dict) else {}
    pol = result_json.get("policy_statements") if isinstance(result_json.get("policy_statements"), dict) else {}
    obs = result_json.get("observed_behaviour") if isinstance(result_json.get("observed_behaviour"), dict) else None
    rec = result_json.get("recommendation") if isinstance(result_json.get("recommendation"), dict) else None

    raw_dims = ps.get("dimensions")
    dimensions: list[dict[str, Any]] = []
    if isinstance(raw_dims, list):
        for item in raw_dims:
            if not isinstance(item, dict) or not item.get("dimension"):
                continue
            dimensions.append(
                {
                    "dimension": _sanitize_text(item.get("dimension")),
                    "label": _sanitize_text(item.get("label") or item.get("dimension")),
                    "status": _sanitize_text(item.get("status") or "unknown"),
                    "has_conflict": bool(item.get("has_conflict")),
                    "weight": int(item.get("weight") or 0),
                    "points_awarded": int(item.get("points_awarded") or 0),
                    "sub_categories": [_sanitize_text(x) for x in (item.get("sub_categories") or []) if _sanitize_text(x)],
                    "explanation": _sanitize_text(item.get("explanation")),
                    "evidence": [_sanitize_text(x) for x in (item.get("evidence") or []) if _sanitize_text(x)],
                    "risk_evidence": [_sanitize_text(x) for x in (item.get("risk_evidence") or []) if _sanitize_text(x)],
                    "safe_evidence": [_sanitize_text(x) for x in (item.get("safe_evidence") or []) if _sanitize_text(x)],
                    "recommendation": _sanitize_text(item.get("recommendation")),
                }
            )

    has_full_dimensions = len(dimensions) > 0

    legacy_findings: list[dict[str, Any]] = []
    raw_findings = scan.get("findings")
    if isinstance(raw_findings, list):
        for f in raw_findings:
            if not isinstance(f, dict):
                continue
            legacy_findings.append(
                {
                    "id": _sanitize_text(f.get("id")),
                    "category": _sanitize_text(f.get("category")),
                    "title": _sanitize_text(f.get("title")),
                    "severity": _sanitize_text(f.get("severity")),
                    "weight": int(f.get("weight") or 0),
                    "description": _sanitize_text(f.get("description")),
                    "recommendation": _sanitize_text(f.get("recommendation")),
                    "evidence": _sanitize_text(f.get("evidence")),
                }
            )

    assessed = scan.get("assessed_risk_score")
    if assessed is None and isinstance(ps.get("assessed_risk_score"), int) and not isinstance(ps.get("assessed_risk_score"), bool):
        assessed = ps.get("assessed_risk_score")

    coverage = scan.get("coverage_percent")
    if coverage is None and isinstance(ps.get("coverage_percent"), (int, float)):
        coverage = float(ps.get("coverage_percent"))

    confidence_raw = scan.get("confidence_level") or ps.get("confidence_level") or ""
    source_raw = scan.get("score_source") or ps.get("score_source") or ""
    scorecard_level = _sanitize_text(scan.get("scorecard_level") or ps.get("scorecard_level") or "")
    scorecard_color = _sanitize_text(scan.get("scorecard_color") or ps.get("scorecard_color") or "").lower()
    risk_score = int(scan.get("risk_score") if scan.get("risk_score") is not None else (ps.get("risk_score") or 0))
    risk_level = _sanitize_text(scan.get("risk_level") or ps.get("risk_level") or "")

    policy_extracted = bool(pol.get("policy_extracted")) if pol else (source_raw == "privacy_policy")
    policy_url = _sanitize_url(pol.get("policy_url"))
    extraction_error = _sanitize_text(pol.get("extraction_error"))

    # Observed website behaviour (strictly separated from policy disclosures)
    obs_signals = scan.get("signals") if isinstance(scan.get("signals"), dict) else {}
    observed_summary: dict[str, Any] = {
        "consent_banner_detected": bool(obs.get("consent_banner_detected")) if obs is not None else bool(obs_signals.get("consent_banner_detected")),
        "prechecked_boxes": int(obs.get("prechecked_boxes") or 0) if obs is not None else int(obs_signals.get("prechecked_boxes") or 0),
        "missing_reject_all": bool(obs.get("missing_reject_all")) if obs is not None else bool(obs_signals.get("missing_reject_all")),
        "hidden_settings": bool(obs.get("hidden_settings")) if obs is not None else bool(obs_signals.get("hidden_settings")),
        "forced_overlay": bool(obs.get("forced_overlay")) if obs is not None else bool(obs_signals.get("forced_overlay")),
        "third_party_scripts_count": int(obs.get("third_party_scripts_count") or 0) if obs is not None else int(obs_signals.get("third_party_scripts_count") or 0),
        "has_privacy_policy_link": bool(obs.get("has_privacy_policy_link")) if obs is not None else bool(obs_signals.get("has_privacy_policy_link")),
        "banner_action_available": _sanitize_text(obs.get("banner_action_available")) if obs is not None else "unknown",
    }

    return {
        "scan_id": int(scan["id"]) if isinstance(scan.get("id"), int) else None,
        "domain": _sanitize_text(scan.get("domain") or "unknown"),
        "page_title": _sanitize_text(scan.get("page_title") or ""),
        "url": _sanitize_url(scan.get("url")),
        "policy_url": policy_url,
        "policy_extracted": policy_extracted,
        "extraction_error": extraction_error,
        "created_at": _sanitize_text(scan.get("created_at") or ""),
        "created_at_display": _format_display_date(scan.get("created_at")),
        "risk_score": risk_score,
        "risk_level": risk_level,
        "scorecard_level": scorecard_level or risk_level or "Not Assessed",
        "scorecard_color": scorecard_color,
        "assessed_risk_score": int(assessed) if isinstance(assessed, int) and not isinstance(assessed, bool) else None,
        "coverage_percent": round(float(coverage), 1) if isinstance(coverage, (int, float)) else None,
        "confidence_level": _sanitize_text(confidence_raw),
        "confidence_label": _CONFIDENCE_LABELS.get(confidence_raw, _sanitize_text(confidence_raw) or "Unavailable"),
        "score_source": _sanitize_text(source_raw),
        "score_source_label": _SOURCE_LABELS.get(source_raw, "Unavailable (legacy record)" if not source_raw else _sanitize_text(source_raw)),
        "summary": _sanitize_text(scan.get("summary") or ps.get("summary") or ""),
        "conflict_count": int(ps.get("conflict_count") or sum(1 for d in dimensions if d["has_conflict"])),
        "has_full_dimensions": has_full_dimensions,
        "dimensions": dimensions,
        "legacy_findings": legacy_findings,
        "observed": observed_summary,
        "recommendation": {
            "recommended_action": _sanitize_text(rec.get("recommended_action")),
            "reason": _sanitize_text(rec.get("reason")),
            "manual_guidance": _sanitize_text(rec.get("manual_guidance")),
        }
        if rec
        else None,
        "disclaimer": _sanitize_text(ps.get("disclaimer") or PROTOTYPE_DISCLAIMER),
        "separation_note": _sanitize_text(result_json.get("separation_note") or SEPARATION_NOTICE),
    }


def _risk_palette(report: dict[str, Any]) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Return (stroke/badge RGB, subtle background RGB) using only Green/Yellow/Red (+ slate if unassessed)."""
    coverage = report.get("coverage_percent")
    if coverage == 0 or report.get("confidence_level") == "insufficient_data":
        return (_COLOR_SLATE, _COLOR_SLATE_BG)
    color = report.get("scorecard_color")
    if color == "red":
        return (_COLOR_RED, _COLOR_RED_BG)
    if color == "yellow":
        return (_COLOR_YELLOW, _COLOR_YELLOW_BG)
    if color == "green":
        return (_COLOR_GREEN, _COLOR_GREEN_BG)
    legacy = report.get("risk_level", "").lower()
    if legacy in {"high", "critical"}:
        return (_COLOR_RED, _COLOR_RED_BG)
    if legacy == "medium":
        return (_COLOR_YELLOW, _COLOR_YELLOW_BG)
    if legacy == "low":
        return (_COLOR_GREEN, _COLOR_GREEN_BG)
    return (_COLOR_SLATE, _COLOR_SLATE_BG)


def _wrap_lines(text: str, max_chars: int) -> list[str]:
    clean = _sanitize_text(text)
    if not clean:
        return []
    return textwrap.wrap(clean, width=max_chars, break_long_words=True, break_on_hyphens=True)


class _SimplePDFBuilder:
    """Minimal pure-Python multi-page PDF 1.4 builder with Helvetica & Helvetica-Bold."""

    PAGE_W = 595.28  # A4 width (pt)
    PAGE_H = 841.89  # A4 height (pt)
    MARGIN_X = 40.0
    MARGIN_TOP = 38.0
    MARGIN_BOTTOM = 44.0

    def __init__(self, footer_left: str) -> None:
        self.footer_left = footer_left
        self.pages: list[list[str]] = []
        self.y = self.PAGE_H - self.MARGIN_TOP
        self._new_page()

    @property
    def content_w(self) -> float:
        return self.PAGE_W - 2 * self.MARGIN_X

    @property
    def cmds(self) -> list[str]:
        return self.pages[-1]

    def _new_page(self) -> None:
        self.pages.append([])
        self.y = self.PAGE_H - self.MARGIN_TOP

    def ensure_space(self, needed: float) -> None:
        if self.y - needed < self.MARGIN_BOTTOM:
            self._new_page()

    def rect(
        self,
        x: float,
        y: float,
        w: float,
        h: float,
        *,
        fill: tuple[float, float, float] | None = None,
        stroke: tuple[float, float, float] | None = None,
        line_width: float = 0.75,
    ) -> None:
        self.cmds.append("q")
        if fill is not None:
            self.cmds.append(f"{fill[0]:.3f} {fill[1]:.3f} {fill[2]:.3f} rg")
        if stroke is not None:
            self.cmds.append(f"{stroke[0]:.3f} {stroke[1]:.3f} {stroke[2]:.3f} RG")
            self.cmds.append(f"{line_width:.2f} w")
        op = "B" if fill is not None and stroke is not None else "f" if fill is not None else "S"
        self.cmds.append(f"{x:.2f} {y:.2f} {w:.2f} {h:.2f} re {op}")
        self.cmds.append("Q")

    def text_at(
        self,
        x: float,
        y: float,
        text: str,
        *,
        font: str = "F1",
        size: float = 10.0,
        color: tuple[float, float, float] = _COLOR_TEXT_DARK,
    ) -> None:
        safe = _pdf_safe(text)
        self.cmds.append(
            f"BT /{font} {size:.2f} Tf {color[0]:.3f} {color[1]:.3f} {color[2]:.3f} rg "
            f"1 0 0 1 {x:.2f} {y:.2f} Tm ({safe}) Tj ET"
        )

    def draw_section_heading(self, title: str) -> None:
        self.ensure_space(28)
        self.y -= 6
        self.rect(self.MARGIN_X, self.y - 2, 3.5, 13, fill=_COLOR_CYAN)
        self.text_at(self.MARGIN_X + 10, self.y + 1, title.upper(), font="F2", size=9.5, color=_COLOR_NAVY_MID)
        self.y -= 10
        self.rect(self.MARGIN_X, self.y, self.content_w, 0.5, fill=_COLOR_CARD_BORDER)
        self.y -= 12

    def draw_paragraph(
        self,
        text: str,
        *,
        x: float | None = None,
        max_chars: int = 96,
        font: str = "F1",
        size: float = 9.0,
        leading: float = 12.5,
        color: tuple[float, float, float] = _COLOR_TEXT_DARK,
        after: float = 6.0,
    ) -> None:
        px = self.MARGIN_X if x is None else x
        for line in _wrap_lines(text, max_chars):
            self.ensure_space(leading + 4)
            self.text_at(px, self.y, line, font=font, size=size, color=color)
            self.y -= leading
        self.y -= after

    def build_bytes(self) -> bytes:
        total_pages = len(self.pages)
        # Stamp running footer on every page.
        for idx, cmds in enumerate(self.pages, start=1):
            cmds.append("q")
            cmds.append(f"{_COLOR_CARD_BORDER[0]:.3f} {_COLOR_CARD_BORDER[1]:.3f} {_COLOR_CARD_BORDER[2]:.3f} rg")
            cmds.append(f"{self.MARGIN_X:.2f} 28.00 {self.content_w:.2f} 0.50 re f")
            cmds.append("Q")
            left = _pdf_safe(self.footer_left)
            right = _pdf_safe(f"Page {idx} of {total_pages}")
            cmds.append(
                f"BT /F1 7.50 Tf {_COLOR_TEXT_MUTED[0]:.3f} {_COLOR_TEXT_MUTED[1]:.3f} {_COLOR_TEXT_MUTED[2]:.3f} rg "
                f"1 0 0 1 {self.MARGIN_X:.2f} 17.00 Tm ({left}) Tj ET"
            )
            cmds.append(
                f"BT /F1 7.50 Tf {_COLOR_TEXT_MUTED[0]:.3f} {_COLOR_TEXT_MUTED[1]:.3f} {_COLOR_TEXT_MUTED[2]:.3f} rg "
                f"1 0 0 1 {self.PAGE_W - self.MARGIN_X - 48:.2f} 17.00 Tm ({right}) Tj ET"
            )

        # Object layout:
        # 1: Catalog, 2: Pages, 3: F1 Helvetica, 4: F2 Helvetica-Bold
        # For each page i: (5 + 2*i) = Page object, (6 + 2*i) = Content stream
        objects: list[bytes] = []
        page_refs = " ".join(f"{5 + 2 * i} 0 R" for i in range(total_pages))

        objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
        objects.append(f"<< /Type /Pages /Kids [{page_refs}] /Count {total_pages} >>".encode("latin-1"))
        objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
        objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")

        for i, cmds in enumerate(self.pages):
            stream_bytes = ("\n".join(cmds) + "\n").encode("latin-1", errors="replace")
            page_obj = (
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {self.PAGE_W:.2f} {self.PAGE_H:.2f}] "
                f"/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {6 + 2 * i} 0 R >>"
            ).encode("latin-1")
            content_obj = (
                f"<< /Length {len(stream_bytes)} >>\nstream\n".encode("latin-1")
                + stream_bytes
                + b"endstream"
            )
            objects.append(page_obj)
            objects.append(content_obj)

        out = bytearray()
        out.extend(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets: list[int] = [0]
        for obj_num, body in enumerate(objects, start=1):
            offsets.append(len(out))
            out.extend(f"{obj_num} 0 obj\n".encode("latin-1"))
            out.extend(body)
            out.extend(b"\nendobj\n")

        xref_offset = len(out)
        out.extend(f"xref\n0 {len(objects) + 1}\n".encode("latin-1"))
        out.extend(b"0000000000 65535 f \n")
        for off in offsets[1:]:
            out.extend(f"{off:010d} 00000 n \n".encode("latin-1"))

        out.extend(
            (
                f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
                f"startxref\n{xref_offset}\n%%EOF\n"
            ).encode("latin-1")
        )
        return bytes(out)


def generate_pdf_report(scan: dict[str, Any]) -> bytes:
    """Generate a polished multi-page PDF privacy risk report for a saved scan."""
    report = build_report_data(scan)
    pdf = _SimplePDFBuilder(
        footer_left="ConsentGuard AI -- Prototype Estimate | Not legal advice"
    )

    # 1. Dark Navy Header Banner with Cyan Accent Bar
    banner_h = 78.0
    banner_y = pdf.y - banner_h
    pdf.rect(pdf.MARGIN_X, banner_y, pdf.content_w, banner_h, fill=_COLOR_NAVY_DARK)
    pdf.rect(pdf.MARGIN_X, banner_y, pdf.content_w, 3.0, fill=_COLOR_CYAN)

    pdf.text_at(pdf.MARGIN_X + 16, banner_y + 52, "ConsentGuard AI", font="F2", size=18, color=_COLOR_WHITE)
    pdf.text_at(pdf.MARGIN_X + 16, banner_y + 36, "Privacy Risk Scorecard Report", font="F1", size=10.5, color=_COLOR_CYAN)
    scan_tag = f"Scan #{report['scan_id']}" if report["scan_id"] is not None else "Saved Scan"
    pdf.text_at(
        pdf.MARGIN_X + 16,
        banner_y + 18,
        f"{report['page_title'] or report['domain']}  |  {report['domain']}  |  {scan_tag}  |  {report['created_at_display']}",
        font="F1",
        size=8.2,
        color=(0.796, 0.835, 0.882),
    )
    pdf.y = banner_y - 16

    # 2. Risk Summary Card
    accent_rgb, bg_rgb = _risk_palette(report)
    summary_lines = _wrap_lines(report["summary"], 90)
    card_h = 78 + max(0, len(summary_lines) - 1) * 11.5
    pdf.ensure_space(card_h + 12)
    card_y = pdf.y - card_h
    pdf.rect(pdf.MARGIN_X, card_y, pdf.content_w, card_h, fill=bg_rgb, stroke=accent_rgb, line_width=1.2)

    is_unassessed = (
        report["coverage_percent"] == 0
        or report["confidence_level"] == "insufficient_data"
    )
    score_headline = (
        "Not Assessed"
        if is_unassessed and not report["has_full_dimensions"]
        else f"{report['risk_score']} / 100"
    )
    pdf.text_at(pdf.MARGIN_X + 14, card_y + card_h - 24, score_headline, font="F2", size=18, color=_COLOR_TEXT_DARK)
    badge_text = (
        "INSUFFICIENT DATA (NOT VERIFIED SAFE)"
        if is_unassessed
        else f"{report['scorecard_level'].upper()}  (Legacy: {report['risk_level'] or 'N/A'})"
    )
    pdf.text_at(pdf.MARGIN_X + 130, card_y + card_h - 22, badge_text, font="F2", size=10, color=accent_rgb)

    assessed_str = (
        f"{report['assessed_risk_score']} / 100"
        if report["assessed_risk_score"] is not None
        else "Not assessed"
    )
    coverage_str = (
        f"{report['coverage_percent']:g}%"
        if report["coverage_percent"] is not None
        else "Unavailable (legacy)"
    )
    metrics = [
        ("OVERALL SCORE", f"{report['risk_score']} / 100"),
        ("ASSESSED SCORE", assessed_str),
        ("COVERAGE", coverage_str),
        ("CONFIDENCE", report["confidence_label"]),
    ]
    col_w = (pdf.content_w - 28) / 4
    metric_y = card_y + card_h - 49
    for idx, (m_key, m_val) in enumerate(metrics):
        mx = pdf.MARGIN_X + 14 + idx * col_w
        pdf.text_at(mx, metric_y + 10, m_key, font="F2", size=6.8, color=_COLOR_TEXT_MUTED)
        pdf.text_at(mx, metric_y - 2, m_val, font="F2", size=9.5, color=_COLOR_TEXT_DARK)

    sy = metric_y - 18
    for line in summary_lines:
        pdf.text_at(pdf.MARGIN_X + 14, sy, line, font="F1", size=8.4, color=_COLOR_TEXT_MUTED)
        sy -= 11.5

    pdf.y = card_y - 14

    if report["conflict_count"] > 0:
        conflict_text = (
            f"Note: {report['conflict_count']} category/categories contain conflicting statements "
            "(both risk-indicating and limiting wording). Conflicts require review and do not prove deception."
        )
        pdf.rect(pdf.MARGIN_X, pdf.y - 24, pdf.content_w, 28, fill=_COLOR_YELLOW_BG, stroke=_COLOR_YELLOW, line_width=0.8)
        for idx, line in enumerate(_wrap_lines(conflict_text, 94)[:2]):
            pdf.text_at(pdf.MARGIN_X + 10, pdf.y - 9 - idx * 10.5, line, font="F1", size=8.0, color=_COLOR_TEXT_DARK)
        pdf.y -= 34

    # 3. Privacy Policy Disclosures vs Observed Website Behaviour (strictly separated)
    pdf.draw_section_heading("Policy Disclosures vs Observed Website Behaviour")
    pdf.draw_paragraph(report["separation_note"], size=8.2, leading=11.2, color=_COLOR_TEXT_MUTED, after=5)

    obs = report["observed"]
    obs_parts = [
        f"Consent banner detected: {'Yes' if obs['consent_banner_detected'] else 'No'}",
        f"Pre-checked boxes: {obs['prechecked_boxes']}",
        f"Missing 'Reject All': {'Yes' if obs['missing_reject_all'] else 'No'}",
        f"Blocking overlay: {'Yes' if obs['forced_overlay'] else 'No'}",
        f"Hidden settings link: {'Yes' if obs['hidden_settings'] else 'No'}",
        f"Third-party scripts loaded: {obs['third_party_scripts_count']} (count alone does not prove data sharing)",
        f"Privacy policy link present: {'Yes' if obs['has_privacy_policy_link'] else 'No'}",
    ]
    pdf.text_at(pdf.MARGIN_X, pdf.y, "A. Privacy Policy Extraction:", font="F2", size=8.6, color=_COLOR_NAVY_MID)
    pdf.y -= 12
    pol_status_text = (
        f"Extracted from {report['policy_url']}" if report["policy_extracted"] and report["policy_url"]
        else f"Policy retrieval failed: {report['extraction_error']}" if report["extraction_error"]
        else f"Source used: {report['score_source_label']}"
    )
    pdf.draw_paragraph(pol_status_text, x=pdf.MARGIN_X + 10, max_chars=92, size=8.3, leading=11.5, after=4)

    pdf.text_at(pdf.MARGIN_X, pdf.y, "B. Observed Website Behaviour (DOM Snapshot):", font="F2", size=8.6, color=_COLOR_NAVY_MID)
    pdf.y -= 12
    for bullet in obs_parts:
        pdf.draw_paragraph(f"- {bullet}", x=pdf.MARGIN_X + 10, max_chars=92, size=8.2, leading=11.0, after=1.5)
    pdf.y -= 4

    # 4. Five Privacy Risk Categories (or honest legacy fallback)
    if report["has_full_dimensions"]:
        pdf.draw_section_heading("5 Privacy Risk Categories")
        for dim in report["dimensions"]:
            status_text = (
                "CONFLICT - REVIEW"
                if dim["has_conflict"]
                else _STATUS_LABELS.get(dim["status"], dim["status"].upper())
            )
            dim_color = (
                _COLOR_YELLOW if dim["has_conflict"]
                else _COLOR_RED if dim["status"] == "detected"
                else _COLOR_GREEN if dim["status"] == "absent_disclosed"
                else _COLOR_SLATE
            )
            expl_lines = _wrap_lines(dim["explanation"], 92)
            sub_line = f"Subcategories: {', '.join(dim['sub_categories'])}" if dim["sub_categories"] else ""
            rec_lines = _wrap_lines(f"Guidance: {dim['recommendation']}", 92) if dim["recommendation"] else []

            ev_lines: list[tuple[str, tuple[float, float, float]]] = []
            if dim["has_conflict"]:
                for e in dim["risk_evidence"][:3]:
                    for ln in _wrap_lines(f'Risk excerpt: "{e}"', 88):
                        ev_lines.append((ln, _COLOR_RED))
                for e in dim["safe_evidence"][:3]:
                    for ln in _wrap_lines(f'Limiting excerpt: "{e}"', 88):
                        ev_lines.append((ln, _COLOR_GREEN))
            else:
                ev_color = _COLOR_GREEN if dim["status"] == "absent_disclosed" else _COLOR_TEXT_MUTED
                for e in dim["evidence"][:3]:
                    for ln in _wrap_lines(f'Excerpt: "{e}"', 88):
                        ev_lines.append((ln, ev_color))

            est_height = (
                22
                + len(expl_lines) * 10.8
                + (12 if sub_line else 0)
                + len(ev_lines) * 10.5
                + len(rec_lines) * 10.5
                + 10
            )
            pdf.ensure_space(min(est_height, 140))

            # Category header bar
            pdf.rect(pdf.MARGIN_X, pdf.y - 14, pdf.content_w, 17, fill=_COLOR_CARD_BG, stroke=_COLOR_CARD_BORDER, line_width=0.6)
            pdf.rect(pdf.MARGIN_X, pdf.y - 14, 3.0, 17, fill=dim_color)
            pdf.text_at(pdf.MARGIN_X + 9, pdf.y - 9, dim["label"], font="F2", size=9.2, color=_COLOR_TEXT_DARK)
            right_label = f"{status_text}  ({dim['points_awarded']}/{dim['weight']} pts)"
            pdf.text_at(pdf.MARGIN_X + pdf.content_w - 165, pdf.y - 9, right_label, font="F2", size=8.0, color=dim_color)
            pdf.y -= 25

            for ln in expl_lines:
                pdf.ensure_space(12)
                pdf.text_at(pdf.MARGIN_X + 8, pdf.y, ln, font="F1", size=8.2, color=_COLOR_TEXT_DARK)
                pdf.y -= 10.8

            if sub_line:
                pdf.draw_paragraph(sub_line, x=pdf.MARGIN_X + 8, max_chars=92, font="F2", size=7.8, leading=10.5, color=_COLOR_NAVY_MID, after=2)

            for ln, ln_color in ev_lines:
                pdf.ensure_space(12)
                pdf.text_at(pdf.MARGIN_X + 12, pdf.y, ln, font="F1", size=7.8, color=ln_color)
                pdf.y -= 10.5

            if rec_lines:
                for ln in rec_lines:
                    pdf.ensure_space(12)
                    pdf.text_at(pdf.MARGIN_X + 8, pdf.y, ln, font="F1", size=8.0, color=_COLOR_TEXT_MUTED)
                    pdf.y -= 10.5

            pdf.y -= 7
    else:
        pdf.draw_section_heading("Legacy Scan Record (Category Breakdown Unavailable)")
        pdf.draw_paragraph(
            "This older scan record does not contain complete 5-category scorecard data (result_json). "
            "Missing categories were intentionally NOT fabricated.",
            size=8.4,
            leading=11.5,
            color=_COLOR_TEXT_MUTED,
            after=6,
        )
        if report["legacy_findings"]:
            for finding in report["legacy_findings"]:
                pdf.ensure_space(40)
                pdf.text_at(
                    pdf.MARGIN_X + 6,
                    pdf.y,
                    f"{finding['title']} [{finding['severity'].upper()} | {finding['weight']} pts]",
                    font="F2",
                    size=8.8,
                    color=_COLOR_TEXT_DARK,
                )
                pdf.y -= 11.5
                if finding["description"]:
                    pdf.draw_paragraph(finding["description"], x=pdf.MARGIN_X + 10, max_chars=92, size=8.1, leading=10.8, after=2)
                if finding["evidence"]:
                    pdf.draw_paragraph(f'Evidence: "{finding["evidence"]}"', x=pdf.MARGIN_X + 10, max_chars=90, size=7.8, leading=10.4, color=_COLOR_TEXT_MUTED, after=2)
                if finding["recommendation"]:
                    pdf.draw_paragraph(f"Recommendation: {finding['recommendation']}", x=pdf.MARGIN_X + 10, max_chars=92, size=8.0, leading=10.6, color=_COLOR_GREEN, after=4)
        else:
            pdf.draw_paragraph("No detailed findings were stored for this legacy scan.", size=8.3, color=_COLOR_TEXT_MUTED)

    # 5. Recommendation
    if report["recommendation"]:
        pdf.draw_section_heading("Consent Recommendation")
        rec = report["recommendation"]
        if rec["reason"]:
            pdf.draw_paragraph(rec["reason"], size=8.6, leading=11.8, color=_COLOR_TEXT_DARK, after=3)
        if rec["manual_guidance"]:
            pdf.draw_paragraph(
                f"Suggested next step: {rec['manual_guidance']}",
                size=8.3,
                leading=11.4,
                color=_COLOR_TEXT_MUTED,
                after=4,
            )

    # 6. Source References
    pdf.draw_section_heading("Source References")
    pdf.draw_paragraph(f"Website scanned: {report['url'] or report['domain']}", size=8.2, leading=11.2, max_chars=95, after=2)
    if report["policy_extracted"] and report["policy_url"]:
        pdf.draw_paragraph(f"Privacy policy analysed: {report['policy_url']}", size=8.2, leading=11.2, max_chars=95, after=2)
    elif report["extraction_error"]:
        pdf.draw_paragraph(f"Privacy policy analysed: Retrieval failed ({report['extraction_error']})", size=8.2, leading=11.2, max_chars=95, after=2)
    else:
        pdf.draw_paragraph("Privacy policy analysed: Not recorded for this scan.", size=8.2, leading=11.2, max_chars=95, after=2)
    pdf.draw_paragraph(f"Source type: {report['score_source_label']}", size=8.2, leading=11.2, after=4)

    # 7. Limitations & Disclaimer
    pdf.draw_section_heading("Limitations & Legal Disclaimer")
    pdf.draw_paragraph(report["disclaimer"], size=8.1, leading=11.2, color=_COLOR_TEXT_MUTED, after=3)
    pdf.draw_paragraph(
        "Limitations: Automated scoring evaluates text disclosures matched against predefined rules "
        "and static DOM snapshots. It does not inspect browser cookies, runtime network traffic, "
        "or post-consent behaviour changes.",
        size=8.0,
        leading=11.0,
        color=_COLOR_TEXT_MUTED,
        after=2,
    )

    return pdf.build_bytes()


CSV_COLUMNS: list[str] = [
    "scan_id",
    "domain",
    "page_title",
    "url",
    "policy_url",
    "scan_date",
    "overall_risk_score",
    "risk_level",
    "scorecard_level",
    "assessed_risk_score",
    "coverage_percent",
    "confidence_level",
    "score_source",
    "record_type",
    "dimension",
    "category_label",
    "status",
    "has_conflict",
    "weight",
    "points_awarded",
    "sub_categories",
    "explanation",
    "risk_evidence",
    "safe_evidence",
    "recommendation",
    "observed_banner_detected",
    "observed_prechecked_boxes",
    "observed_missing_reject_all",
    "observed_forced_overlay",
    "observed_third_party_scripts",
    "disclaimer",
]


def generate_csv_report(scan: dict[str, Any]) -> str:
    """Generate a formula-injection-safe CSV export of structured category-level findings."""
    report = build_report_data(scan)
    obs = report["observed"]
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=CSV_COLUMNS, lineterminator="\n")
    writer.writeheader()

    base = {
        "scan_id": _csv_safe(report["scan_id"]),
        "domain": _csv_safe(report["domain"]),
        "page_title": _csv_safe(report["page_title"]),
        "url": _csv_safe(report["url"]),
        "policy_url": _csv_safe(report["policy_url"]),
        "scan_date": _csv_safe(report["created_at"]),
        "overall_risk_score": _csv_safe(report["risk_score"]),
        "risk_level": _csv_safe(report["risk_level"]),
        "scorecard_level": _csv_safe(report["scorecard_level"]),
        "assessed_risk_score": _csv_safe(report["assessed_risk_score"]),
        "coverage_percent": _csv_safe(report["coverage_percent"]),
        "confidence_level": _csv_safe(report["confidence_level"]),
        "score_source": _csv_safe(report["score_source"]),
        "observed_banner_detected": _csv_safe(obs["consent_banner_detected"]),
        "observed_prechecked_boxes": _csv_safe(obs["prechecked_boxes"]),
        "observed_missing_reject_all": _csv_safe(obs["missing_reject_all"]),
        "observed_forced_overlay": _csv_safe(obs["forced_overlay"]),
        "observed_third_party_scripts": _csv_safe(obs["third_party_scripts_count"]),
        "disclaimer": _csv_safe(report["disclaimer"]),
    }

    if report["has_full_dimensions"]:
        for dim in report["dimensions"]:
            risk_ev = dim["risk_evidence"] if dim["has_conflict"] else (
                dim["evidence"] if dim["status"] == "detected" else []
            )
            safe_ev = dim["safe_evidence"] if dim["has_conflict"] else (
                dim["evidence"] if dim["status"] == "absent_disclosed" else []
            )
            writer.writerow(
                {
                    **base,
                    "record_type": "dimension",
                    "dimension": _csv_safe(dim["dimension"]),
                    "category_label": _csv_safe(dim["label"]),
                    "status": _csv_safe(dim["status"]),
                    "has_conflict": _csv_safe(dim["has_conflict"]),
                    "weight": _csv_safe(dim["weight"]),
                    "points_awarded": _csv_safe(dim["points_awarded"]),
                    "sub_categories": _csv_safe("; ".join(dim["sub_categories"])),
                    "explanation": _csv_safe(dim["explanation"]),
                    "risk_evidence": _csv_safe(" | ".join(risk_ev)),
                    "safe_evidence": _csv_safe(" | ".join(safe_ev)),
                    "recommendation": _csv_safe(dim["recommendation"]),
                }
            )
    elif report["legacy_findings"]:
        for finding in report["legacy_findings"]:
            writer.writerow(
                {
                    **base,
                    "record_type": "legacy_finding",
                    "dimension": "",
                    "category_label": _csv_safe(finding["category"] or finding["title"]),
                    "status": _csv_safe(finding["severity"]),
                    "has_conflict": "",
                    "weight": _csv_safe(finding["weight"]),
                    "points_awarded": _csv_safe(finding["weight"]),
                    "sub_categories": "",
                    "explanation": _csv_safe(finding["description"]),
                    "risk_evidence": _csv_safe(finding["evidence"]),
                    "safe_evidence": "",
                    "recommendation": _csv_safe(finding["recommendation"]),
                }
            )
    else:
        writer.writerow(
            {
                **base,
                "record_type": "legacy_summary",
                "dimension": "",
                "category_label": "Legacy scan (no category breakdown stored)",
                "status": "unavailable",
                "has_conflict": "",
                "weight": "",
                "points_awarded": "",
                "sub_categories": "",
                "explanation": _csv_safe(report["summary"]),
                "risk_evidence": "",
                "safe_evidence": "",
                "recommendation": "",
            }
        )

    return buf.getvalue()
