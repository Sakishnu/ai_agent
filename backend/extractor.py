"""Privacy Policy link discovery and BeautifulSoup readable text extractor."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup, Tag

NOISE_TAGS = {
    "script",
    "style",
    "noscript",
    "svg",
    "iframe",
    "nav",
    "header",
    "footer",
    "aside",
    "form",
    "button",
}

NOISE_ROLES = {"navigation", "banner", "contentinfo", "complementary"}

NOISE_ATTR_PATTERN = re.compile(
    r"(^|[-_\s])(nav|navbar|navigation|menu|sidebar|footer|header|breadcrumb|cookie[-_]?banner|social[-_]?links)($|[-_\s])",
    re.IGNORECASE,
)

PRIVACY_TEXT_SCORES = [
    (re.compile(r"^privacy\s+policy$", re.I), 100),
    (re.compile(r"privacy\s+policy", re.I), 85),
    (re.compile(r"privacy\s+notice", re.I), 80),
    (re.compile(r"your\s+privacy\s+choices", re.I), 70),
    (re.compile(r"\bprivacy\b", re.I), 50),
]

PRIVACY_HREF_SCORES = [
    (re.compile(r"privacy[-_]?policy", re.I), 60),
    (re.compile(r"privacy[-_]?notice", re.I), 55),
    (re.compile(r"/legal/privacy|/privacy/?$", re.I), 50),
    (re.compile(r"privacy", re.I), 35),
]


def _is_valid_http_url(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def find_privacy_policy_link(html: str, base_url: str) -> str | None:
    """Identify the most likely Privacy Policy URL from HTML anchor tags."""
    if not html or not html.strip():
        return None

    soup = BeautifulSoup(html, "html.parser")
    best_url: str | None = None
    best_score = 0

    for anchor in soup.find_all("a", href=True):
        raw_href = (anchor.get("href") or "").strip()
        if (
            not raw_href
            or raw_href.startswith("#")
            or raw_href.lower().startswith(("javascript:", "mailto:", "tel:"))
        ):
            continue

        resolved = urljoin(base_url, raw_href)
        if not _is_valid_http_url(resolved):
            continue

        text = " ".join(anchor.get_text(" ", strip=True).split())
        score = 0

        for pattern, pts in PRIVACY_TEXT_SCORES:
            if pattern.search(text):
                score = max(score, pts)
                break

        for pattern, pts in PRIVACY_HREF_SCORES:
            if pattern.search(raw_href):
                score += pts
                break

        if score > 0 and anchor.find_parent("footer") is not None:
            score += 10

        if score > best_score:
            best_score = score
            best_url = resolved

    return best_url


def _remove_irrelevant_elements(soup: BeautifulSoup) -> None:
    """Strip navigation, scripts, headers, footers, and UI chrome from the DOM."""
    for tag_name in NOISE_TAGS:
        for el in soup.find_all(tag_name):
            el.decompose()

    for el in list(soup.find_all(True)):
        if not isinstance(el, Tag) or el.attrs is None:
            continue
        if el.name in {"html", "body", "main", "article"}:
            continue

        role = (el.get("role") or "").strip().lower()
        if role in NOISE_ROLES:
            el.decompose()
            continue

        classes = " ".join(el.get("class") or [])
        el_id = el.get("id") or ""
        if NOISE_ATTR_PATTERN.search(classes) or NOISE_ATTR_PATTERN.search(el_id):
            el.decompose()


def _select_main_container(soup: BeautifulSoup) -> Tag:
    """Pick the primary content container after removing navigation chrome."""
    for selector in ("main", "article", '[role="main"]', "body"):
        found = soup.select_one(selector)
        if found is not None:
            return found
    return soup


def extract_readable_policy(html: str, source_url: str) -> dict[str, Any]:
    """Extract clean, section-preserved privacy policy text from HTML."""
    if not html or not html.strip():
        return {
            "success": False,
            "source_url": source_url,
            "page_title": "",
            "sections": [],
            "readable_text": "",
            "source_references": [source_url] if source_url else [],
            "error_message": "The retrieved page was empty and contained no privacy policy text.",
        }

    soup = BeautifulSoup(html, "html.parser")
    page_title = ""
    if soup.title and soup.title.string:
        page_title = " ".join(soup.title.string.split())

    _remove_irrelevant_elements(soup)
    container = _select_main_container(soup)

    sections: list[dict[str, Any]] = []
    current_heading = "Overview"
    current_level = 1
    current_lines: list[str] = []
    references: list[str] = [source_url] if source_url else []
    seen_lines: set[str] = set()

    for link in container.find_all("a", href=True):
        href = (link.get("href") or "").strip()
        if href and not href.startswith("#") and not href.lower().startswith(("javascript:", "mailto:", "tel:")):
            resolved = urljoin(source_url, href)
            if _is_valid_http_url(resolved) and resolved not in references and len(references) < 10:
                references.append(resolved)

    def flush_section() -> None:
        if current_lines:
            sections.append(
                {
                    "heading": current_heading,
                    "level": current_level,
                    "content": "\n\n".join(current_lines),
                }
            )

    for node in container.find_all(["h1", "h2", "h3", "h4", "h5", "h6", "p", "li"]):
        text = " ".join(node.get_text(" ", strip=True).split())
        if not text:
            continue

        if node.name.startswith("h") and len(node.name) == 2 and node.name[1].isdigit():
            flush_section()
            current_heading = text
            current_level = int(node.name[1])
            current_lines = []
        else:
            formatted = f"- {text}" if node.name == "li" else text
            if formatted not in seen_lines:
                seen_lines.add(formatted)
                current_lines.append(formatted)

    flush_section()

    readable_blocks: list[str] = []
    for sec in sections:
        prefix = "#" * min(6, max(1, sec["level"]))
        readable_blocks.append(f"{prefix} {sec['heading']}\n{sec['content']}")

    readable_text = "\n\n".join(readable_blocks).strip()

    if len(readable_text) < 50:
        return {
            "success": False,
            "source_url": source_url,
            "page_title": page_title,
            "sections": [],
            "readable_text": "",
            "source_references": references,
            "error_message": (
                "Could not extract readable privacy policy text from the page. "
                "The page may require JavaScript rendering or block automated access."
            ),
        }

    return {
        "success": True,
        "source_url": source_url,
        "page_title": page_title,
        "sections": sections,
        "readable_text": readable_text,
        "source_references": references,
        "error_message": None,
    }


def _get_with_timeout_retry(
    http: httpx.Client,
    url: str,
    retries: int = 1,
) -> httpx.Response:
    """Fetch a URL, retrying strictly on timeout exceptions up to `retries` times."""
    for attempt in range(retries + 1):
        try:
            response = http.get(url)
            response.raise_for_status()
            return response
        except httpx.TimeoutException:
            if attempt >= retries:
                raise
    raise AssertionError("Unreachable timeout retry state")


def fetch_and_extract_policy(
    url: str,
    page_html: str | None = None,
    policy_url: str | None = None,
    timeout: float = 20.0,
    client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Locate the privacy policy link (if needed), fetch it, and extract readable text."""
    if not _is_valid_http_url(url) and not (policy_url and _is_valid_http_url(policy_url)):
        return {
            "success": False,
            "source_url": policy_url or url,
            "page_title": "",
            "sections": [],
            "readable_text": "",
            "source_references": [],
            "error_message": "A valid HTTP or HTTPS website URL is required to extract a privacy policy.",
        }

    headers = {"User-Agent": "ConsentGuardAI/1.0 (+local-privacy-agent)"}
    own_client = client is None
    http = client or httpx.Client(follow_redirects=True, timeout=timeout, headers=headers)

    try:
        target_policy_url = policy_url.strip() if policy_url else None

        if not target_policy_url:
            if page_html:
                target_policy_url = find_privacy_policy_link(page_html, url)
            else:
                try:
                    home_res = _get_with_timeout_retry(http, url, retries=1)
                    target_policy_url = find_privacy_policy_link(home_res.text, str(home_res.url))
                except httpx.HTTPError as exc:
                    return {
                        "success": False,
                        "source_url": url,
                        "page_title": "",
                        "sections": [],
                        "readable_text": "",
                        "source_references": [url],
                        "error_message": f"Unable to retrieve the website to locate its Privacy Policy link ({exc}).",
                    }

        if not target_policy_url:
            return {
                "success": False,
                "source_url": url,
                "page_title": "",
                "sections": [],
                "readable_text": "",
                "source_references": [url],
                "error_message": "No Privacy Policy link was found on the current website.",
            }

        try:
            policy_res = _get_with_timeout_retry(http, target_policy_url, retries=1)
        except httpx.HTTPError as exc:
            return {
                "success": False,
                "source_url": target_policy_url,
                "page_title": "",
                "sections": [],
                "readable_text": "",
                "source_references": [target_policy_url],
                "error_message": f"Could not retrieve the Privacy Policy from {target_policy_url} ({exc}).",
            }

        content_type = (policy_res.headers.get("content-type") or "").lower()
        if content_type and "html" not in content_type and "text" not in content_type:
            return {
                "success": False,
                "source_url": str(policy_res.url),
                "page_title": "",
                "sections": [],
                "readable_text": "",
                "source_references": [str(policy_res.url)],
                "error_message": (
                    f"The Privacy Policy at {policy_res.url} returned unsupported content type '{content_type}'."
                ),
            }

        return extract_readable_policy(policy_res.text, str(policy_res.url))
    finally:
        if own_client:
            http.close()
