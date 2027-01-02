"""Structural and contract tests for the ConsentGuard AI Chrome extension."""

from __future__ import annotations

import json
from pathlib import Path

EXTENSION_DIR = Path(__file__).resolve().parent.parent / "extension"


def test_manifest_v3_and_required_assets():
    manifest = json.loads((EXTENSION_DIR / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["manifest_version"] == 3
    assert set(manifest["permissions"]) == {"activeTab", "scripting"}
    assert manifest["host_permissions"] == ["http://127.0.0.1:8000/*"]
    assert manifest["action"]["default_popup"] == "popup.html"
    for rel_path in (
        "background.js",
        "content.js",
        "popup.html",
        "popup.css",
        "popup.js",
        "icons/icon16.png",
        "icons/icon32.png",
        "icons/icon48.png",
        "icons/icon128.png",
    ):
        assert (EXTENSION_DIR / rel_path).exists()


def test_floating_panel_and_popup_requirements():
    content_js = (EXTENSION_DIR / "content.js").read_text(encoding="utf-8")
    background_js = (EXTENSION_DIR / "background.js").read_text(encoding="utf-8")
    popup_js = (EXTENSION_DIR / "popup.js").read_text(encoding="utf-8")
    popup_css = (EXTENSION_DIR / "popup.css").read_text(encoding="utf-8")

    # Automatic bottom-right floating agent panel, Trusted-Types safe (no innerHTML)
    assert "bottom:16px;right:16px" in content_js
    assert "DOMContentLoaded" in content_js
    assert "attachShadow" in content_js
    assert "all: initial;" in content_js
    assert ".innerHTML" not in content_js
    assert "RUN_AGENT_WORKFLOW" in content_js
    assert "RUN_AGENT_WORKFLOW" in background_js
    assert "/api/agent/run" in background_js
    assert "TOGGLE_PANEL" in content_js
    assert "TOGGLE_PANEL" in background_js
    assert "cg-min-btn" in content_js
    assert "cg-close-btn" in content_js
    assert ".slice(0, 3)" in content_js
    assert "Approve & Reject All" in content_js

    # Toolbar popup dark navy/cyan theme from origin/main + Manual URL Analysis
    assert "border-radius: 14px" in popup_css
    assert "#22d3ee" in popup_css
    assert ".agent-score-box" in popup_css
    assert ".agent-metrics-grid" in popup_css
    assert ".history-detail" in popup_css
    assert "view-item-btn" in popup_js
    assert "Manual URL Analysis" in popup_js

    # Toolbar badge logic preserved (origin/main navy/white + strict 3 risk colours)
    assert "clearActionBadge" in background_js
    assert "setRiskBadge" in background_js
    assert "#0b1324" in background_js
    assert "#ffffff" in background_js
    assert "#10b981" not in background_js
    assert "setBadgeTextColor" in background_js


def test_phase3_to_4_scorecard_ui_contracts_and_history():
    content_js = (EXTENSION_DIR / "content.js").read_text(encoding="utf-8")
    popup_js = (EXTENSION_DIR / "popup.js").read_text(encoding="utf-8")
    popup_css = (EXTENSION_DIR / "popup.css").read_text(encoding="utf-8")
    background_js = (EXTENSION_DIR / "background.js").read_text(encoding="utf-8")

    # Floating panel and popup both read backend scorecard fields directly (no JS recomputation)
    for src in (content_js, popup_js):
        assert "computeMetrics" not in src
        assert "scorecard_color" in src
        assert "scorecard_level" in src
        assert "coverage_percent" in src
        assert "confidence_level" in src
        assert "assessed_risk_score" in src
        assert "score_source" in src
        assert "has_conflict" in src
        assert "risk_evidence" in src
        assert "safe_evidence" in src
        assert "sub_categories" in src
        assert "does not prove deception" in src
        assert "5 Privacy Risk Categories" in src
        assert "Source References" in src
        assert "Privacy policy analysed:" in src
        assert "Website scanned:" in src
        assert "Not retrieved during this scan" in src
        assert "No privacy categories could be assessed from the available text." in src
        assert "Missing information is not evidence of safety" in src
        assert "Not Specified" in src
        assert "Overall Score" in src
        assert "Assessed Score" in src
        assert "No major policy risk clauses detected" not in src
        assert "Observation-based findings from page text" in src
        assert "does not prove data sharing" in src
        assert "Privacy policy could not be retrieved." in src
        assert "Privacy policy was retrieved, but no categories could be assessed." in src
        assert "does not prove the policy contains no disclosures" in src
        assert "Retrieval failed" in src
        assert "Action:" in src
        assert "Verify (Missing Disclosure):" in src
        assert "? INSUFFICIENT INFO" not in src
        assert "INSUFFICIENT INFORMATION – NOT VERIFIED SAFE" not in src
        assert ">N/A<" not in src

    # Strictly 3 risk colours (no grey risk badge, no orange)
    assert 'confidenceLevel === "insufficient_data"' in background_js
    assert '"#16a34a"' in background_js
    assert '"#ca8a04"' in background_js
    assert '"#dc2626"' in background_js
    assert '"#6b7280"' not in background_js
    assert "#f97316" not in background_js
    assert "#f97316" not in popup_css
    assert "sc-green" in popup_css
    assert "sc-yellow" in popup_css
    assert "sc-red" in popup_css
    assert "sc-grey" not in popup_css
    assert "dim-not-specified" in popup_css

    # Phase 4.2: History pagination, view saved scan, delete controls
    assert "/api/agent/run" in popup_js
    assert "/api/score" in popup_js
    assert "/api/extract-policy" in popup_js
    assert "/api/history?limit=" in popup_js
    assert "/api/history/${scanId}" in popup_js
    assert "viewSavedScan" in popup_js
    assert "Back to History" in popup_js
    assert "history-pager" in popup_js

    # Phase 4.3: Scan Comparison UI contracts inside History tab (no 4th tab)
    popup_html = (EXTENSION_DIR / "popup.html").read_text(encoding="utf-8")
    assert 'data-tab="compare"' not in popup_html
    assert "compareBar" in popup_html
    assert "compareSelectedBtn" in popup_html
    assert "clearCompareBtn" in popup_html
    assert "/api/history/compare?previous_id=" in popup_js
    assert "selectedCompareScans" in popup_js
    assert "compare-checkbox" in popup_js
    assert "renderScanComparison" in popup_js
    assert "Became Unspecified" in popup_js
    assert "No Longer Detected" in popup_js
    assert "Newly Detected" in popup_js
    assert "Latest Scan Recommendation" in popup_js
    assert "Added evidence:" in popup_js
    assert "Removed evidence:" in popup_js
    assert "normalizeDomain" in popup_js
    assert ".compare-bar" in popup_css
    assert ".compare-grid" in popup_css
    assert ".compare-checkbox" in popup_css

    # Phase 4.4: Exportable PDF and CSV reports inside popup
    assert "/export/${format}" in popup_js
    assert "Export PDF" in popup_js
    assert "Export CSV" in popup_js
    assert "downloadScanReport" in popup_js
    assert "buildExportBarHtml" in popup_js
    assert "wireExportControls" in popup_js
    assert ".export-bar" in popup_css
    assert ".export-status" in popup_css

    # Ensure zero git conflict markers remain in any extension file or this test
    for rel in ("background.js", "content.js", "popup.css", "popup.js"):
        txt = (EXTENSION_DIR / rel).read_text(encoding="utf-8")
        assert "<<<<<<<" not in txt and ">>>>>>>" not in txt
