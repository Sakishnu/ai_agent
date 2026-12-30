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

    # Controls, 3 findings, 1 recommendation, expandable refs, loading & error states
    assert "cg-min-btn" in content_js
    assert "cg-close-btn" in content_js
    assert ".slice(0, 3)" in content_js
    assert "cg-approve-reject-btn" in content_js
    assert "cg-refs-toggle" in content_js
    assert "Analyzing privacy &amp; consent risks..." in content_js
    assert "cg-retry-btn" in content_js

    # Background worker handles agent workflow fetch
    assert "RUN_AGENT_WORKFLOW" in content_js
    assert "RUN_AGENT_WORKFLOW" in background_js
    assert "/api/agent/run" in background_js
