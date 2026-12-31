"""Tests for the BeautifulSoup Privacy Policy extractor and /api/extract-policy."""

from __future__ import annotations

import httpx
from fastapi.testclient import TestClient

from backend.extractor import (
    extract_readable_policy,
    fetch_and_extract_policy,
    find_privacy_policy_link,
)
from backend.main import app


SAMPLE_HOME_HTML = """
<!DOCTYPE html>
<html>
<head><title>Example App</title></head>
<body>
  <nav>
    <a href="/home">Home</a>
    <a href="javascript:void(0)">Menu</a>
  </nav>
  <main><p>Welcome to Example App.</p></main>
  <footer>
    <a href="/legal/terms">Terms of Service</a>
    <a href="/legal/privacy-policy">Privacy Policy</a>
  </footer>
</body>
</html>
"""

SAMPLE_POLICY_HTML = """
<!DOCTYPE html>
<html>
<head><title>Privacy Policy - Example App</title></head>
<body>
  <header>
    <nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav>
  </header>
  <aside class="sidebar">Related Links</aside>
  <main>
    <h1>Privacy Policy</h1>
    <p>Effective Date: January 1, 2026. We value your privacy and explain our practices below.</p>
    <h2>1. Information We Collect</h2>
    <p>We collect account details you provide directly, such as your name and email address.</p>
    <ul>
      <li>Account registration details</li>
      <li>Technical diagnostics and browser version</li>
    </ul>
    <h2>2. Your Rights</h2>
    <p>You may request deletion of your personal data by visiting <a href="https://example.com/data-rights">Data Rights Portal</a>.</p>
  </main>
  <footer>Copyright 2026 Example App. All rights reserved.</footer>
  <script>console.log("tracking");</script>
</body>
</html>
"""


def test_find_privacy_policy_link_resolves_relative_footer_link():
    link = find_privacy_policy_link(SAMPLE_HOME_HTML, "https://example.com/app")
    assert link == "https://example.com/legal/privacy-policy"


def test_find_privacy_policy_link_returns_none_when_absent():
    html = "<html><body><a href='/about'>About Us</a><a href='#top'>Top</a></body></html>"
    assert find_privacy_policy_link(html, "https://example.com") is None


def test_extract_readable_policy_strips_nav_and_preserves_headings_and_refs():
    result = extract_readable_policy(SAMPLE_POLICY_HTML, "https://example.com/legal/privacy-policy")
    assert result["success"] is True
    assert result["page_title"] == "Privacy Policy - Example App"
    assert "Home" not in result["readable_text"]
    assert "Pricing" not in result["readable_text"]
    assert "Related Links" not in result["readable_text"]
    assert "Copyright 2026" not in result["readable_text"]
    assert "console.log" not in result["readable_text"]

    headings = [s["heading"] for s in result["sections"]]
    assert headings == ["Privacy Policy", "1. Information We Collect", "2. Your Rights"]
    assert "# Privacy Policy" in result["readable_text"]
    assert "## 1. Information We Collect" in result["readable_text"]
    assert "- Account registration details" in result["readable_text"]
    assert "https://example.com/legal/privacy-policy" in result["source_references"]
    assert "https://example.com/data-rights" in result["source_references"]


def test_extract_readable_policy_empty_returns_clear_error():
    result = extract_readable_policy("<html><body><nav>Menu</nav></body></html>", "https://example.com/privacy")
    assert result["success"] is False
    assert result["readable_text"] == ""
    assert "Could not extract readable privacy policy text" in result["error_message"]


def test_fetch_and_extract_policy_with_mock_transport():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/":
            return httpx.Response(200, text=SAMPLE_HOME_HTML, headers={"content-type": "text/html"})
        if request.url.path == "/legal/privacy-policy":
            return httpx.Response(200, text=SAMPLE_POLICY_HTML, headers={"content-type": "text/html"})
        return httpx.Response(404, text="Not Found")

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport, follow_redirects=True) as mock_client:
        result = fetch_and_extract_policy("https://example.com/", client=mock_client)

    assert result["success"] is True
    assert result["source_url"] == "https://example.com/legal/privacy-policy"
    assert len(result["sections"]) == 3


def test_fetch_and_extract_policy_reports_unreachable_without_inventing():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="Service Unavailable")

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as mock_client:
        result = fetch_and_extract_policy(
            "https://example.com/",
            policy_url="https://example.com/privacy",
            client=mock_client,
        )

    assert result["success"] is False
    assert result["readable_text"] == ""
    assert "Could not retrieve the Privacy Policy" in result["error_message"]


def test_api_extract_policy_endpoint_no_link_returns_clear_message(tmp_path, monkeypatch):
    monkeypatch.setenv("CONSENTGUARD_DB_PATH", str(tmp_path / "test.db"))
    with TestClient(app) as client:
        res = client.post(
            "/api/extract-policy",
            json={
                "url": "https://example.com/",
                "page_html": "<html><body><a href='/contact'>Contact</a></body></html>",
            },
        )
    assert res.status_code == 200
    body = res.json()
    assert body["success"] is False
    assert body["readable_text"] == ""
    assert body["error_message"] == "No Privacy Policy link was found on the current website."


def test_fetch_policy_retries_once_on_timeout_then_succeeds():
    attempts = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise httpx.ReadTimeout("simulated timeout", request=request)
        return httpx.Response(200, text=SAMPLE_POLICY_HTML, headers={"content-type": "text/html"})

    with httpx.Client(transport=httpx.MockTransport(handler)) as mock_client:
        result = fetch_and_extract_policy(
            "https://example.com/",
            policy_url="https://example.com/privacy",
            client=mock_client,
        )

    assert attempts["count"] == 2
    assert result["success"] is True
    assert len(result["sections"]) == 3


def test_fetch_policy_stops_after_one_timeout_retry():
    attempts = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        attempts["count"] += 1
        raise httpx.ReadTimeout("persistent timeout", request=request)

    with httpx.Client(transport=httpx.MockTransport(handler)) as mock_client:
        result = fetch_and_extract_policy(
            "https://example.com/",
            policy_url="https://example.com/privacy",
            client=mock_client,
        )

    assert attempts["count"] == 2  # 1 initial + 1 retry only
    assert result["success"] is False
    assert "Could not retrieve the Privacy Policy" in result["error_message"]


def test_fetch_policy_does_not_retry_http_403_or_404():
    for status_code in (403, 404):
        attempts = {"count": 0}

        def handler(_request: httpx.Request, code=status_code) -> httpx.Response:
            attempts["count"] += 1
            return httpx.Response(code, text="Error")

        with httpx.Client(transport=httpx.MockTransport(handler)) as mock_client:
            result = fetch_and_extract_policy(
                "https://example.com/",
                policy_url="https://example.com/privacy",
                client=mock_client,
            )

        assert attempts["count"] == 1
        assert result["success"] is False
        assert str(status_code) in result["error_message"]


def test_fetch_policy_default_timeout_is_20_seconds():
    import inspect

    sig = inspect.signature(fetch_and_extract_policy)
    assert sig.parameters["timeout"].default == 20.0
