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

    # Image 1: Automatic bottom-right floating agent panel, Trusted-Types safe
    assert "bottom:16px;right:16px" in content_js
    assert "DOMContentLoaded" in content_js
    assert "attachShadow" in content_js
    assert "all: initial;" in content_js
    assert ".innerHTML" not in content_js
    assert "RUN_AGENT_WORKFLOW" in content_js
    assert "Overall Score" in content_js
    assert "Assessed Score" in content_js
    assert "Coverage" in content_js
    assert "Confidence" in content_js
    assert "Top Findings" in content_js
    assert "5 Privacy Risk Categories" in content_js
    assert "Approve & Reject All" in content_js

    # Image 2: Toolbar popup with dark navy/cyan theme, 14px border, and concise 4-metric card
    assert "renderAgentPopupResult" in popup_js
    assert "/api/agent/run" in popup_js
    assert "Overall Score" in popup_js
    assert "Assessed Score" in popup_js
    assert "Coverage" in popup_js
    assert "Confidence" in popup_js
    assert "border-radius: 14px" in popup_css
    assert "#22d3ee" in popup_css
    assert ".agent-score-box" in popup_css
    assert ".agent-metrics-grid" in popup_css
    assert "view-item-btn" in popup_js
    assert "Past Score:" in popup_js
    assert ".history-detail" in popup_css
    assert "Manual URL Analysis" in popup_js
    assert "/api/score" in popup_js

    # Toolbar badge logic preserved
    assert "clearActionBadge" in background_js
    assert "setRiskBadge" in background_js
    assert "#0b1324" in background_js
    assert "#ffffff" in background_js
    assert "#10b981" not in background_js
    assert "setBadgeTextColor" in background_js
