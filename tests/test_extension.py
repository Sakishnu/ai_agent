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
    for rel_path in (
        "background.js",
        "content.js",
        "popup.html",
        "popup.css",
        "popup.js",
        "icons/icon16.png",
        "icons/icon48.png",
        "icons/icon128.png",
    ):
        assert (EXTENSION_DIR / rel_path).exists()


def test_floating_panel_requirements_in_content_and_background():
    content_js = (EXTENSION_DIR / "content.js").read_text(encoding="utf-8")
    background_js = (EXTENSION_DIR / "background.js").read_text(encoding="utf-8")

    # Compact bottom-right black panel with white text and no full-page backdrop
    assert "bottom:16px;right:16px" in content_js
    assert "pointer-events:none" in content_js
    assert "background: #000000" in content_js
    assert "color: #ffffff" in content_js
    assert "attachShadow" in content_js
    assert "all: initial;" in content_js

    # Controls, 3 findings, evidence snippets, aligned scorecard level, expandable refs, loading & error states
    assert "cg-min-btn" in content_js
    assert "cg-close-btn" in content_js
    assert ".slice(0, 3)" in content_js
    assert "scoreObj.scorecard_level" in content_js
    assert "cg-evidence" in content_js
    assert "cg-approve-reject-btn" in content_js
    assert "cg-refs-toggle" in content_js
    assert "Analyzing privacy &amp; consent risks..." in content_js
    assert "cg-retry-btn" in content_js

    # Background worker handles agent workflow fetch
    assert "RUN_AGENT_WORKFLOW" in content_js
    assert "RUN_AGENT_WORKFLOW" in background_js
    assert "/api/agent/run" in background_js


def test_phase3_scorecard_ui_contracts_and_accessibility():
    content_js = (EXTENSION_DIR / "content.js").read_text(encoding="utf-8")
    popup_js = (EXTENSION_DIR / "popup.js").read_text(encoding="utf-8")
    popup_css = (EXTENSION_DIR / "popup.css").read_text(encoding="utf-8")
    background_js = (EXTENSION_DIR / "background.js").read_text(encoding="utf-8")

    # Floating panel and popup both use backend scorecard fields directly
    for src in (content_js, popup_js):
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

        # Phase 3.1: No N/A score display or separate grey insufficient-info risk badge
        assert "? INSUFFICIENT INFO" not in src
        assert "INSUFFICIENT INFORMATION – NOT VERIFIED SAFE" not in src
        assert ">N/A<" not in src
        assert "No privacy categories could be assessed from the available text." in src
        assert "Missing information is not evidence of safety" in src
        assert "Not Specified" in src

    # Strictly 3 risk colours in background badge (no grey risk badge, no orange)
    assert 'confidenceLevel === "insufficient_data"' in background_js
    assert '"#16a34a"' in background_js
    assert '"#ca8a04"' in background_js
    assert '"#dc2626"' in background_js
    assert '"#6b7280"' not in background_js
    assert "#f97316" not in background_js
    assert "#f97316" not in popup_css

    # Popup uses backend endpoints without duplicating scoring formulas
    assert "/api/agent/run" in popup_js
    assert "/api/score" in popup_js
    assert "/api/extract-policy" in popup_js
    assert "/api/history" in popup_js
    assert "sc-green" in popup_css
    assert "sc-yellow" in popup_css
    assert "sc-red" in popup_css
    assert "sc-grey" not in popup_css
    assert "cg-grey" not in content_js
    assert "dim-not-specified" in popup_css

    # Final Phase 3 UI corrections: accurate Top Findings, split Overall/Assessed scores, evidence clarity
    for src in (content_js, popup_js):
        assert "No major policy risk clauses detected" not in src
        assert "Overall Score" in src
        assert "Assessed Score" in src
        assert "Observation-based findings from page text" in src
        assert "does not prove data sharing" in src
        assert "dimensions" in src and '.filter((d) => d.status === "detected")' in src

        # Phase 3.2: extraction error transparency & failed retrieval vs insufficient disclosures
        assert "extraction_error" in src or "extractionError" in src
        assert "Privacy policy could not be retrieved." in src
        assert "Privacy policy was retrieved, but no categories could be assessed." in src
        assert "does not prove the policy contains no disclosures" in src
        assert "Retrieval failed" in src

        # Phase 4.1: clearly distinguish detected risk actions from missing-disclosure checks
        assert "Action:" in src
        assert "Verify (Missing Disclosure):" in src

    # Phase 4.2: History pagination, view saved scan, and delete controls
    assert "/api/history?limit=" in popup_js
    assert "/api/history/${scanId}" in popup_js
    assert "viewSavedScan" in popup_js
    assert "Back to History" in popup_js
    assert "coverage_percent" in popup_js
