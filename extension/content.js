/* ConsentGuard AI content script - Trusted-Types-safe automatic bottom-right floating agent */

(() => {
  if (window.__consentGuardInitialized) {
    return;
  }
  window.__consentGuardInitialized = true;

  const BANNER_SELECTORS = [
    "[id*='cookie' i]",
    "[class*='cookie' i]",
    "[id*='consent' i]",
    "[class*='consent' i]",
    "[id*='gdpr' i]",
    "[class*='gdpr' i]",
    "[id*='onetrust' i]",
    "[id*='CybotCookiebot' i]",
    "[aria-label*='cookie' i]",
    "[aria-label*='consent' i]",
    "[role='dialog']"
  ];

  const CONSENT_KEYWORDS = /(cookie|consent|privacy|gdpr|ccpa|personal data|tracking|preferences|legitimate interest|advertis)/i;
  const ACCEPT_PATTERN = /(accept all|allow all|agree|i accept|got it|accept cookies)/i;
  const REJECT_PATTERN = /(reject all|decline all|deny all|refuse|only necessary|essential only)/i;
  const SETTINGS_PATTERN = /(manage|settings|preferences|customize|options|more info)/i;
  const PANEL_HOST_ID = "consentguard-floating-panel-host";

  function clearEl(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function h(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, val] of Object.entries(attrs || {})) {
      if (val === undefined || val === null || val === false) continue;
      if (key === "className") node.className = val;
      else if (key === "textContent") node.textContent = val;
      else if (key === "style" && typeof val === "string") node.setAttribute("style", val);
      else if (key.startsWith("on") && typeof val === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (val === true) {
        node.setAttribute(key, "");
      } else {
        node.setAttribute(key, String(val));
      }
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      if (typeof child === "string" || typeof child === "number") {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  function isVisible(el) {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function collectBannerContainers() {
    const matched = new Set();
    for (const selector of BANNER_SELECTORS) {
      document.querySelectorAll(selector).forEach((el) => {
        if (isVisible(el)) {
          const text = (el.innerText || "").trim();
          if (text.length >= 25 && CONSENT_KEYWORDS.test(text)) {
            matched.add(el);
          }
        }
      });
    }
    return Array.from(matched);
  }

  function countPrecheckedConsentBoxes() {
    let count = 0;
    const checkboxes = document.querySelectorAll("input[type='checkbox']:checked");
    checkboxes.forEach((cb) => {
      const containerText = (
        (cb.closest("label")?.innerText || "") +
        " " +
        (cb.parentElement?.innerText || "") +
        " " +
        (cb.name || "") +
        " " +
        (cb.id || "")
      ).toLowerCase();

      const isConsentRelated =
        /(marketing|newsletter|promo|offer|partner|third|share|cookie|tracking|analytics|consent|agree|terms|privacy|personalized)/.test(
          containerText
        );
      if (isConsentRelated) {
        count += 1;
      }
    });
    return count;
  }

  function countThirdPartyScripts() {
    const currentHost = window.location.hostname;
    let count = 0;
    document.querySelectorAll("script[src]").forEach((script) => {
      try {
        const srcHost = new URL(script.src, window.location.href).hostname;
        if (srcHost && srcHost !== currentHost) {
          count += 1;
        }
      } catch {
        // Ignore malformed script URLs
      }
    });
    return count;
  }

  function findPrivacyPolicyUrl() {
    let bestUrl = null;
    let bestScore = 0;
    const links = document.querySelectorAll("a[href]");
    for (const link of links) {
      const rawHref = (link.getAttribute("href") || "").trim();
      if (!rawHref || rawHref.startsWith("#") || /^(javascript:|mailto:|tel:)/i.test(rawHref)) {
        continue;
      }
      let resolved;
      try {
        resolved = new URL(rawHref, window.location.href).href;
      } catch {
        continue;
      }
      if (!/^https?:/i.test(resolved)) continue;

      const text = (link.innerText || "").trim().toLowerCase();
      const hrefLower = rawHref.toLowerCase();
      let score = 0;
      if (text === "privacy policy") score = 100;
      else if (text.includes("privacy policy")) score = 85;
      else if (text.includes("privacy notice")) score = 80;
      else if (/\bprivacy\b/.test(text)) score = 50;

      if (/privacy[-_]?policy/.test(hrefLower)) score += 60;
      else if (hrefLower.includes("privacy")) score += 35;

      if (score > 0 && link.closest("footer")) score += 10;
      if (score > bestScore) {
        bestScore = score;
        bestUrl = resolved;
      }
    }
    return bestUrl;
  }

  function hasPrivacyPolicyLink() {
    return findPrivacyPolicyUrl() !== null;
  }

  function scanPage() {
    const banners = collectBannerContainers();
    const consentBannerDetected = banners.length > 0;

    let bannerText = banners.map((el) => el.innerText.trim()).join("\n\n");
    if (!bannerText) {
      bannerText = (document.body?.innerText || "").slice(0, 8000);
    } else {
      bannerText = bannerText.slice(0, 15000);
    }

    let hasAcceptAll = false;
    let hasRejectAll = false;
    let hasSettings = false;
    let hiddenSettings = false;
    let forcedOverlay = false;

    const inspectScope = banners.length > 0 ? banners : [document.body].filter(Boolean);
    for (const root of inspectScope) {
      const buttons = root.querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']");
      buttons.forEach((btn) => {
        if (!isVisible(btn)) return;
        const label = (btn.innerText || btn.value || btn.getAttribute("aria-label") || "").trim();
        if (ACCEPT_PATTERN.test(label)) hasAcceptAll = true;
        if (REJECT_PATTERN.test(label)) hasRejectAll = true;
        if (SETTINGS_PATTERN.test(label)) {
          hasSettings = true;
          if (btn.tagName === "A") {
            hiddenSettings = true;
          }
        }
      });

      if (banners.includes(root)) {
        const style = window.getComputedStyle(root);
        const rect = root.getBoundingClientRect();
        const coversViewport =
          style.position === "fixed" &&
          rect.width >= window.innerWidth * 0.7 &&
          rect.height >= window.innerHeight * 0.5;
        if (coversViewport && !hasRejectAll) {
          forcedOverlay = true;
        }
      }
    }

    let bannerActionAvailable = "none";
    if (consentBannerDetected) {
      if (hasRejectAll) bannerActionAvailable = "reject_all";
      else if (hasSettings) bannerActionAvailable = "manage_preferences";
      else if (hasAcceptAll) bannerActionAvailable = "accept_only";
      else bannerActionAvailable = "unknown";
    }

    return {
      url: window.location.href,
      page_title: document.title || "",
      privacy_policy_url: findPrivacyPolicyUrl(),
      banner_action_available: bannerActionAvailable,
      text: bannerText,
      signals: {
        prechecked_boxes: countPrecheckedConsentBoxes(),
        missing_reject_all: consentBannerDetected && hasAcceptAll && !hasRejectAll,
        hidden_settings: consentBannerDetected && hiddenSettings && !hasRejectAll,
        forced_overlay: forcedOverlay,
        third_party_scripts_count: countThirdPartyScripts(),
        has_privacy_policy_link: hasPrivacyPolicyLink(),
        consent_banner_detected: consentBannerDetected
      }
    };
  }

  function runAgentWorkflow(payload) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: "RUN_AGENT_WORKFLOW", payload }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.ok) {
          reject(new Error(response?.error || "Could not reach ConsentGuard AI backend"));
          return;
        }
        resolve(response.data);
      });
    });
  }

  function formatConfidenceLabel(level) {
    const labels = {
      high: "High",
      medium: "Medium",
      low: "Low",
      insufficient_data: "Insufficient data"
    };
    return labels[level] || String(level || "Unknown");
  }

  function formatSourceLabel(source) {
    const labels = {
      privacy_policy: "Privacy policy",
      observed_text_fallback: "Page text (fallback)",
      manual_text: "Manual text"
    };
    return labels[source] || "Unknown source";
  }

  function getEvidenceSourceLabel(scoreSource) {
    if (scoreSource === "privacy_policy") return "Policy excerpt";
    if (scoreSource === "observed_text_fallback") return "Observed page text (not confirmed full policy)";
    return "Submitted text excerpt";
  }

  function normalizeComparableUrl(raw) {
    try {
      const u = new URL(raw);
      return `${u.origin}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
    } catch {
      return String(raw || "").trim().replace(/\/+$/, "").toLowerCase();
    }
  }

  function getScorecardVisual(scoreObj) {
    const coveragePct = typeof scoreObj.coverage_percent === "number" ? scoreObj.coverage_percent : 0;
    const isUnassessed = coveragePct === 0 || scoreObj.confidence_level === "insufficient_data";
    if (isUnassessed) {
      return { colorClass: "", badgeText: "", isUnassessed: true };
    }
    if (scoreObj.scorecard_color === "red") {
      return {
        colorClass: "cg-red",
        badgeText: `▲ ${scoreObj.scorecard_level || "HIGH RISK"}`,
        isUnassessed: false
      };
    }
    if (scoreObj.scorecard_color === "yellow") {
      return {
        colorClass: "cg-yellow",
        badgeText: `! ${scoreObj.scorecard_level || "MEDIUM RISK"}`,
        isUnassessed: false
      };
    }
    return {
      colorClass: "cg-green",
      badgeText: `✓ ${scoreObj.scorecard_level || "LOW RISK"}`,
      isUnassessed: false
    };
  }

  function buildObservedNotes(obs) {
    if (!obs) return [];
    const notes = [];
    if (obs.prechecked_boxes > 0) {
      notes.push(`${obs.prechecked_boxes} pre-checked consent box(es) observed on page.`);
    }
    if (obs.missing_reject_all) {
      notes.push("No matching 'Reject All' button observed on the banner.");
    }
    if (obs.forced_overlay) {
      notes.push("Blocking consent overlay observed on the page.");
    }
    if (obs.third_party_scripts_count > 0) {
      notes.push(
        `${obs.third_party_scripts_count} third-party script(s) loaded (script presence alone does not prove data sharing).`
      );
    }
    return notes;
  }

  const AGENT_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .cg-panel {
      pointer-events: auto;
      width: 340px;
      max-width: calc(100vw - 32px);
      max-height: 78vh;
      display: flex;
      flex-direction: column;
      background: #000000;
      color: #ffffff;
      border: 1px solid #333333;
      border-radius: 12px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 12.5px;
      line-height: 1.45;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.6);
      overflow: hidden;
    }
    .cg-panel.minimized { width: auto; max-height: none; }
    .cg-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 12px;
      background: #0d0f14;
      border-bottom: 1px solid #262626;
      flex-shrink: 0;
    }
    .cg-panel.minimized .cg-header { border-bottom: none; }
    .cg-title { font-weight: 700; font-size: 13px; color: #ffffff; }
    .cg-controls { display: flex; gap: 5px; }
    .cg-icon-btn {
      background: transparent;
      color: #ffffff;
      border: 1px solid #404040;
      border-radius: 4px;
      width: 24px;
      height: 24px;
      font-size: 13px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .cg-icon-btn:hover { background: #1a1a1a; }
    .cg-body { padding: 10px 12px 12px; overflow-y: auto; flex: 1; }
    .cg-panel.minimized .cg-body { display: none; }
    .cg-score-card {
      border-radius: 8px;
      padding: 10px;
      margin-bottom: 9px;
      border: 1px solid #52525b;
      background: #141414;
    }
    .cg-score-card.cg-green { border-color: #22c55e; background: rgba(34, 197, 94, 0.14); }
    .cg-score-card.cg-yellow { border-color: #eab308; background: rgba(234, 179, 8, 0.14); }
    .cg-score-card.cg-red { border-color: #ef4444; background: rgba(239, 68, 68, 0.14); }
    .cg-unassessed-card {
      border-radius: 8px;
      padding: 10px;
      margin-bottom: 9px;
      border: 1px solid #404040;
      background: #141414;
      color: #f4f4f5;
      font-size: 12px;
      line-height: 1.4;
    }
    .cg-score-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .cg-score { font-size: 20px; font-weight: 800; color: #ffffff; }
    .cg-risk-pill {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.02em;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid currentColor;
      white-space: nowrap;
    }
    .cg-risk-pill.cg-green { color: #86efac; }
    .cg-risk-pill.cg-yellow { color: #fde047; }
    .cg-risk-pill.cg-red { color: #fca5a5; }
    .cg-score-split { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; margin-top: 8px; }
    .cg-score-box {
      background: rgba(0, 0, 0, 0.38);
      border: 1px solid #3f3f46;
      border-radius: 6px;
      padding: 6px 7px;
    }
    .cg-score-box-val { font-size: 16px; font-weight: 800; color: #ffffff; line-height: 1.15; }
    .cg-score-box-hint { font-size: 9.5px; color: #d4d4d8; margin-top: 2px; line-height: 1.25; }
    .cg-meta-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; margin-top: 8px; font-size: 11.5px; }
    .cg-meta-item { background: rgba(0, 0, 0, 0.35); border: 1px solid #333333; border-radius: 5px; padding: 4px 6px; }
    .cg-meta-key { display: block; font-size: 10px; text-transform: uppercase; color: #b3b3b3; }
    .cg-meta-val { font-weight: 700; color: #ffffff; }
    .cg-conflict-alert {
      margin: 8px 0;
      padding: 7px 8px;
      border-radius: 6px;
      border: 1px solid #eab308;
      background: rgba(234, 179, 8, 0.14);
      color: #fef08a;
      font-size: 11.5px;
      line-height: 1.35;
    }
    .cg-label {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #b3b3b3;
      margin: 10px 0 5px;
    }
    .cg-source-note { margin: 4px 0 6px; font-size: 11px; color: #d4d4d8; line-height: 1.35; }
    .cg-obs-note { margin: 3px 0 0; font-size: 10.5px; color: #d4d4d8; line-height: 1.35; }
    .cg-dim {
      border: 1px solid #2b2b2b;
      border-radius: 6px;
      margin-bottom: 5px;
      background: #0d0d0d;
      overflow: hidden;
    }
    .cg-dim summary {
      list-style: none;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 8px;
      font-size: 12px;
      color: #ffffff;
    }
    .cg-dim summary::-webkit-details-marker { display: none; }
    .cg-dim summary:hover { background: #171717; }
    .cg-dim-name { font-weight: 600; }
    .cg-dim-badge {
      font-size: 10.5px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 999px;
      border: 1px solid currentColor;
      white-space: nowrap;
    }
    .cg-dim-badge.cg-green { color: #86efac; }
    .cg-dim-badge.cg-yellow { color: #fde047; }
    .cg-dim-badge.cg-red { color: #fca5a5; }
    .cg-dim-badge.cg-not-specified { color: #d4d4d8; border-color: #52525b; }
    .cg-dim-body { padding: 6px 8px 8px; border-top: 1px solid #222222; font-size: 11.5px; color: #e5e7eb; }
    .cg-subcats { display: flex; flex-wrap: wrap; gap: 4px; margin: 5px 0 3px; }
    .cg-subcat-tag {
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 4px;
      background: #1f2937;
      border: 1px solid #4b5563;
      color: #f3f4f6;
    }
    .cg-ev-label { font-size: 10.5px; font-weight: 700; margin-top: 5px; color: #ffffff; }
    .cg-evidence {
      margin-top: 3px;
      padding: 4px 6px;
      border-left: 2px solid #52525b;
      background: #141414;
      font-size: 11px;
      color: #e5e7eb;
      word-break: break-word;
    }
    .cg-evidence.cg-ev-risk { border-left-color: #ef4444; }
    .cg-evidence.cg-ev-safe { border-left-color: #22c55e; }
    .cg-dim-rec { margin: 6px 0 0; color: #d4d4d8; font-size: 11px; }
    .cg-list { margin: 0; padding-left: 16px; color: #ffffff; font-size: 12px; }
    .cg-list li { margin-bottom: 5px; }
    .cg-rec { margin: 0; color: #ffffff; font-size: 12px; }
    .cg-refs-toggle {
      margin-top: 8px;
      background: transparent;
      color: #ffffff;
      border: 1px solid #3f3f46;
      border-radius: 5px;
      padding: 5px 8px;
      font-size: 11.5px;
      cursor: pointer;
      width: 100%;
      text-align: left;
    }
    .cg-refs-toggle:hover { background: #171717; }
    .cg-refs {
      display: none;
      margin-top: 6px;
      padding: 6px;
      border: 1px solid #262626;
      border-radius: 5px;
      font-size: 11px;
      word-break: break-all;
      color: #d4d4d8;
    }
    .cg-refs.open { display: block; }
    .cg-status { color: #d4d4d8; margin: 4px 0; font-size: 11.5px; }
    .cg-disclaimer { margin-top: 8px; padding-top: 6px; border-top: 1px solid #222222; font-size: 10.5px; color: #a1a1aa; }
    .cg-retry {
      margin-top: 7px;
      background: #ffffff;
      color: #000000;
      border: none;
      border-radius: 5px;
      padding: 6px 11px;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
    }
  `;

  function buildDimensionNode(dim, scoreSource) {
    let badgeClass = "cg-not-specified";
    let badgeText = "Not Specified";
    if (dim.has_conflict) {
      badgeClass = "cg-yellow";
      badgeText = "⚠ Conflict";
    } else if (dim.status === "detected") {
      badgeClass = "cg-red";
      badgeText = "▲ Risk Found";
    } else if (dim.status === "absent_disclosed") {
      badgeClass = "cg-green";
      badgeText = "✓ Limited";
    }

    const subCats = Array.isArray(dim.sub_categories) ? dim.sub_categories : [];
    const subCatsEl = subCats.length
      ? h(
          "div",
          { className: "cg-subcats" },
          subCats.map((sc) => h("span", { className: "cg-subcat-tag", textContent: sc }))
        )
      : null;

    const evSourceLabel = getEvidenceSourceLabel(scoreSource);
    const evNodes = [];
    if (dim.has_conflict) {
      evNodes.push(
        h("div", { className: "cg-ev-label", textContent: `Risk-indicating ${evSourceLabel.toLowerCase()}:` })
      );
      const riskItems = dim.risk_evidence || [];
      if (riskItems.length) {
        riskItems.forEach((e) =>
          evNodes.push(h("div", { className: "cg-evidence cg-ev-risk", textContent: `“${e}”` }))
        );
      } else {
        evNodes.push(h("div", { className: "cg-evidence cg-ev-risk", textContent: "No direct risk excerpt returned." }));
      }
      evNodes.push(
        h("div", { className: "cg-ev-label", textContent: `Limiting ${evSourceLabel.toLowerCase()}:` })
      );
      const safeItems = dim.safe_evidence || [];
      if (safeItems.length) {
        safeItems.forEach((e) =>
          evNodes.push(h("div", { className: "cg-evidence cg-ev-safe", textContent: `“${e}”` }))
        );
      } else {
        evNodes.push(h("div", { className: "cg-evidence cg-ev-safe", textContent: "No direct limiting excerpt returned." }));
      }
    } else if (dim.evidence && dim.evidence.length) {
      const evClass = dim.status === "absent_disclosed" ? "cg-ev-safe" : "cg-ev-risk";
      evNodes.push(h("div", { className: "cg-ev-label", textContent: `${evSourceLabel}:` }));
      dim.evidence.forEach((e) =>
        evNodes.push(h("div", { className: `cg-evidence ${evClass}`, textContent: `“${e}”` }))
      );
    } else if (dim.status === "detected") {
      evNodes.push(
        h("div", { className: "cg-evidence cg-ev-risk", textContent: "No direct excerpt was returned for this category." })
      );
    }

    const recLabel = dim.has_conflict
      ? "Review:"
      : dim.status === "detected"
      ? "Action:"
      : dim.status === "unknown"
      ? "Verify (Missing Disclosure):"
      : "Note:";

    return h(
      "details",
      { className: "cg-dim", open: Boolean(dim.has_conflict || dim.status === "detected") },
      h(
        "summary",
        {},
        h("span", { className: "cg-dim-name", textContent: dim.label }),
        h("span", { className: `cg-dim-badge ${badgeClass}`, textContent: badgeText })
      ),
      h(
        "div",
        { className: "cg-dim-body" },
        h("div", { textContent: dim.explanation }),
        subCatsEl,
        ...evNodes,
        dim.recommendation
          ? h(
              "p",
              { className: "cg-dim-rec" },
              h("strong", { textContent: `${recLabel} ` }),
              dim.recommendation
            )
          : null
      )
    );
  }

  function openFloatingPanel() {
    if (document.getElementById(PANEL_HOST_ID)) return;
    if (!/^https?:/i.test(window.location.href)) return;

    const host = document.createElement("div");
    host.id = PANEL_HOST_ID;
    host.setAttribute(
      "style",
      "position:fixed;bottom:16px;right:16px;z-index:2147483647;pointer-events:none;"
    );

    const shadow = host.attachShadow({ mode: "open" });
    const styleEl = document.createElement("style");
    styleEl.textContent = AGENT_CSS;
    shadow.appendChild(styleEl);

    const minBtn = h("button", {
      className: "cg-icon-btn",
      id: "cg-min-btn",
      title: "Minimize",
      "aria-label": "Minimize panel",
      textContent: "_"
    });
    const closeBtn = h("button", {
      className: "cg-icon-btn",
      id: "cg-close-btn",
      title: "Close",
      "aria-label": "Close panel",
      textContent: "×"
    });
    const bodyEl = h(
      "div",
      { className: "cg-body", id: "cg-body" },
      h("div", { className: "cg-status", textContent: "Analyzing privacy & consent risks..." })
    );

    const panel = h(
      "div",
      { className: "cg-panel", role: "region", "aria-label": "ConsentGuard AI Summary" },
      h(
        "div",
        { className: "cg-header" },
        h("span", { className: "cg-title", textContent: "ConsentGuard AI" }),
        h("div", { className: "cg-controls" }, minBtn, closeBtn)
      ),
      bodyEl
    );

    shadow.appendChild(panel);
    (document.body || document.documentElement).appendChild(host);

    minBtn.addEventListener("click", () => {
      const isMin = panel.classList.toggle("minimized");
      minBtn.textContent = isMin ? "+" : "_";
      minBtn.title = isMin ? "Expand" : "Minimize";
    });
    closeBtn.addEventListener("click", () => host.remove());

    function findReliableRejectButton() {
      const banners = collectBannerContainers();
      for (const root of banners) {
        const buttons = root.querySelectorAll("button, [role='button'], input[type='button']");
        for (const btn of buttons) {
          if (!isVisible(btn)) continue;
          const label = (btn.innerText || btn.value || btn.getAttribute("aria-label") || "").trim();
          if (REJECT_PATTERN.test(label)) return btn;
        }
      }
      return null;
    }

    function renderResult(data, pageInfo) {
      clearEl(bodyEl);
      const scoreObj = data.privacy_score || {};
      const visual = getScorecardVisual(scoreObj);
      const coveragePct = typeof scoreObj.coverage_percent === "number" ? scoreObj.coverage_percent : 0;
      const confidenceText = formatConfidenceLabel(scoreObj.confidence_level);
      const scoreSource = scoreObj.score_source || "observed_text_fallback";
      const sourceText = formatSourceLabel(scoreSource);
      const policyExtracted = Boolean(data.policy_statements?.policy_extracted);
      const extractionError = String(data.policy_statements?.extraction_error || "").trim();
      const hasExtractionFailure = !policyExtracted && Boolean(extractionError);
      const isFallback = scoreSource === "observed_text_fallback" || !policyExtracted;
      const dimensions = Array.isArray(scoreObj.dimensions) ? scoreObj.dimensions : [];
      const overallScoreText = `${scoreObj.risk_score ?? 0} / 100`;

      if (visual.isUnassessed) {
        const unassessedTitle = hasExtractionFailure
          ? "Privacy policy could not be retrieved."
          : policyExtracted
          ? "Privacy policy was retrieved, but no categories could be assessed."
          : "No privacy categories could be assessed from the available text.";
        const unassessedDetail = hasExtractionFailure
          ? "The policy fetch failed, so this result does not prove the policy contains no disclosures."
          : policyExtracted
          ? "No disclosures matched the 5 tracked categories. Missing information is not evidence of safety — please review the privacy policy directly."
          : "Missing information is not evidence of safety. Please review the website's privacy policy directly.";

        bodyEl.appendChild(
          h(
            "div",
            { className: "cg-unassessed-card", role: "status", "aria-live": "polite" },
            h("div", {}, h("strong", { textContent: unassessedTitle })),
            h("div", { className: "cg-obs-note", style: "margin-top:4px;", textContent: unassessedDetail }),
            hasExtractionFailure
              ? h(
                  "div",
                  { className: "cg-evidence cg-ev-risk", style: "margin-top:6px;" },
                  h("strong", { textContent: "Error: " }),
                  extractionError
                )
              : null,
            h(
              "div",
              { className: "cg-meta-grid" },
              h(
                "div",
                { className: "cg-meta-item" },
                h("span", { className: "cg-meta-key", textContent: "Coverage" }),
                h("span", { className: "cg-meta-val", textContent: `${coveragePct}%` })
              ),
              h(
                "div",
                { className: "cg-meta-item" },
                h("span", { className: "cg-meta-key", textContent: "Confidence" }),
                h("span", { className: "cg-meta-val", textContent: confidenceText })
              )
            )
          )
        );
      } else {
        const hasAssessedScore = typeof scoreObj.assessed_risk_score === "number";
        bodyEl.appendChild(
          h(
            "div",
            { className: `cg-score-card ${visual.colorClass}`, role: "status", "aria-live": "polite" },
            h(
              "div",
              { className: "cg-score-row" },
              h("span", { className: "cg-score", textContent: overallScoreText }),
              h("span", { className: `cg-risk-pill ${visual.colorClass}`, textContent: visual.badgeText })
            ),
            h(
              "div",
              { className: "cg-score-split" },
              h(
                "div",
                { className: "cg-score-box" },
                h("span", { className: "cg-meta-key", textContent: "Overall Score" }),
                h("div", { className: "cg-score-box-val", textContent: overallScoreText }),
                h("div", { className: "cg-score-box-hint", textContent: "All 5 categories (unknown adds 0, not safe)." })
              ),
              hasAssessedScore
                ? h(
                    "div",
                    { className: "cg-score-box" },
                    h("span", { className: "cg-meta-key", textContent: "Assessed Score" }),
                    h("div", { className: "cg-score-box-val", textContent: `${scoreObj.assessed_risk_score} / 100` }),
                    h("div", { className: "cg-score-box-hint", textContent: `Disclosed items only (${coveragePct}% covered).` })
                  )
                : null
            ),
            h(
              "div",
              { className: "cg-meta-grid" },
              h(
                "div",
                { className: "cg-meta-item" },
                h("span", { className: "cg-meta-key", textContent: "Coverage" }),
                h("span", { className: "cg-meta-val", textContent: `${coveragePct}%` })
              ),
              h(
                "div",
                { className: "cg-meta-item" },
                h("span", { className: "cg-meta-key", textContent: "Confidence" }),
                h("span", { className: "cg-meta-val", textContent: confidenceText })
              )
            )
          )
        );
      }

      const conflictCount = Number(scoreObj.conflict_count || 0);
      if (conflictCount > 0) {
        bodyEl.appendChild(
          h(
            "div",
            { className: "cg-conflict-alert" },
            h("strong", { textContent: `⚠ ${conflictCount} Conflicting Statement(s) ` }),
            "— Text contains both risk and limiting statements. Please review (does not prove deception)."
          )
        );
      }

      // Top Findings generated from the 5 privacy-risk dimension results
      const detectedDims = dimensions
        .filter((d) => d.status === "detected")
        .slice()
        .sort((a, b) => Number(Boolean(b.has_conflict)) - Number(Boolean(a.has_conflict)) || (b.weight || 0) - (a.weight || 0));
      const topDims = detectedDims.slice(0, 3);
      const obsNotes = buildObservedNotes(data.observed_behaviour);
      const hasActionableObs = Boolean(
        data.observed_behaviour &&
        (data.observed_behaviour.prechecked_boxes > 0 ||
          data.observed_behaviour.missing_reject_all ||
          data.observed_behaviour.forced_overlay)
      );

      bodyEl.appendChild(h("div", { className: "cg-label", textContent: "Top Findings" }));
      if (topDims.length > 0) {
        bodyEl.appendChild(
          h("p", {
            className: "cg-source-note",
            textContent: isFallback
              ? "Observation-based findings from page text — full privacy policy was not confirmed."
              : "Findings from extracted privacy policy statements."
          })
        );
        bodyEl.appendChild(
          h(
            "ul",
            { className: "cg-list" },
            topDims.map((d) => {
              const snippet = (d.risk_evidence && d.risk_evidence[0]) || (d.evidence && d.evidence[0]) || "";
              const tag = d.has_conflict ? " (Conflicting statements)" : "";
              return h(
                "li",
                {},
                h("div", {}, h("strong", { textContent: d.label }), tag),
                snippet ? h("div", { className: "cg-evidence cg-ev-risk", textContent: `“${snippet}”` }) : null
              );
            })
          )
        );
      } else if (visual.isUnassessed) {
        if (hasActionableObs) {
          bodyEl.appendChild(
            h("p", {
              className: "cg-source-note",
              textContent: "Policy disclosures were unavailable. Website observations only (not confirmed policy violations):"
            })
          );
          bodyEl.appendChild(
            h("ul", { className: "cg-list" }, obsNotes.slice(0, 3).map((n) => h("li", { textContent: n })))
          );
        } else {
          bodyEl.appendChild(
            h("p", { className: "cg-rec", textContent: "No privacy statements were available to confirm risks or safety." })
          );
        }
      } else if (Number(scoreObj.unknown_count || 0) > 0) {
        bodyEl.appendChild(
          h("p", {
            className: "cg-rec",
            textContent: `No risk statements were matched in disclosed items; ${scoreObj.unknown_count} category/categories remain unspecified (not verified safe).`
          })
        );
      } else {
        bodyEl.appendChild(
          h("p", { className: "cg-rec", textContent: "All 5 privacy categories were explicitly limited in the disclosed text." })
        );
      }

      bodyEl.appendChild(h("div", { className: "cg-label", textContent: "5 Privacy Risk Categories" }));
      if (dimensions.length) {
        dimensions.forEach((d) => bodyEl.appendChild(buildDimensionNode(d, scoreSource)));
      } else {
        bodyEl.appendChild(h("p", { className: "cg-status", textContent: "No category breakdown available." }));
      }

      if (obsNotes.length) {
        bodyEl.appendChild(h("div", { className: "cg-label", textContent: "Website Observations (Separate)" }));
        bodyEl.appendChild(
          h("ul", { className: "cg-list" }, obsNotes.map((n) => h("li", { textContent: n })))
        );
        bodyEl.appendChild(
          h("p", {
            className: "cg-obs-note",
            textContent: "Observed website behaviour is kept separate from privacy policy statements and does not prove policy violations."
          })
        );
      }

      const recObj = data.recommendation || {};
      const canApproveReject =
        recObj.can_auto_execute_on_approval && findReliableRejectButton() !== null;
      const actionStatus = h("div", { id: "cg-action-status", className: "cg-status" });
      bodyEl.appendChild(h("div", { className: "cg-label", textContent: "Recommendation" }));
      bodyEl.appendChild(
        h("p", { className: "cg-rec", textContent: recObj.reason || "Review site privacy settings before granting consent." })
      );
      if (canApproveReject) {
        bodyEl.appendChild(
          h("button", {
            className: "cg-retry",
            id: "cg-approve-reject-btn",
            textContent: "Approve & Reject All",
            onClick: (e) => {
              const rejectBtn = findReliableRejectButton();
              if (rejectBtn) {
                rejectBtn.click();
                e.currentTarget.disabled = true;
                actionStatus.textContent = "Applied Reject All with your explicit approval.";
              } else {
                actionStatus.textContent = "Banner control could not be clicked reliably. Please act manually.";
              }
            }
          })
        );
      } else {
        bodyEl.appendChild(
          h("p", {
            className: "cg-status",
            style: "margin-top:6px;",
            textContent: recObj.manual_guidance || "Please manage consent choices manually."
          })
        );
      }
      bodyEl.appendChild(actionStatus);

      const rawPolicyUrl = data.policy_statements?.policy_url || "";
      const hasDistinctPolicyUrl =
        Boolean(policyExtracted && rawPolicyUrl) &&
        normalizeComparableUrl(rawPolicyUrl) !== normalizeComparableUrl(pageInfo.url);

      const refsChildren = hasDistinctPolicyUrl
        ? [
            h("div", {}, h("strong", { textContent: "Privacy policy analysed: " }), rawPolicyUrl),
            h("div", { style: "margin-top:4px;" }, h("strong", { textContent: "Website scanned: " }), pageInfo.url)
          ]
        : hasExtractionFailure
        ? [
            h("div", {}, h("strong", { textContent: "Website scanned: " }), pageInfo.url),
            h(
              "div",
              { style: "margin-top:4px;" },
              h("strong", { textContent: "Privacy policy analysed: " }),
              `Retrieval failed (${extractionError}).`
            )
          ]
        : [
            h("div", {}, h("strong", { textContent: "Website scanned: " }), pageInfo.url),
            h(
              "div",
              { style: "margin-top:4px;" },
              h("strong", { textContent: "Privacy policy analysed: " }),
              "Not retrieved during this scan (page text analysed as fallback)."
            )
          ];
      refsChildren.push(
        h("div", { style: "margin-top:4px;" }, h("strong", { textContent: "Source type: " }), sourceText)
      );

      const refsBox = h("div", { className: "cg-refs", id: "cg-refs" }, ...refsChildren);
      const refsBtn = h("button", {
        className: "cg-refs-toggle",
        id: "cg-refs-toggle",
        "aria-expanded": "false",
        textContent: "▸ Source References",
        onClick: () => {
          const isOpen = refsBox.classList.toggle("open");
          refsBtn.setAttribute("aria-expanded", String(isOpen));
          refsBtn.textContent = isOpen ? "▾ Source References" : "▸ Source References";
        }
      });
      bodyEl.appendChild(refsBtn);
      bodyEl.appendChild(refsBox);
      bodyEl.appendChild(
        h("div", {
          className: "cg-disclaimer",
          textContent: `${scoreObj.score_label || "Prototype Estimate"} • Not legal advice.`
        })
      );
    }

    async function runPanelAnalysis() {
      clearEl(bodyEl);
      bodyEl.appendChild(
        h("div", { className: "cg-status", textContent: "Analyzing privacy & consent risks..." })
      );
      try {
        const pageInfo = scanPage();
        const data = await runAgentWorkflow({
          url: pageInfo.url,
          page_title: pageInfo.page_title,
          observed_text: pageInfo.text,
          signals: pageInfo.signals,
          privacy_policy_url: pageInfo.privacy_policy_url,
          banner_action_available: pageInfo.banner_action_available
        });
        renderResult(data, pageInfo);
      } catch (err) {
        clearEl(bodyEl);
        bodyEl.appendChild(
          h(
            "div",
            { className: "cg-status" },
            err?.message || "Could not connect to ConsentGuard AI backend (http://127.0.0.1:8000).",
            h("br"),
            h("button", {
              className: "cg-retry",
              id: "cg-retry-btn",
              textContent: "Retry",
              onClick: runPanelAnalysis
            })
          )
        );
      }
    }

    runPanelAnalysis();
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === "SCAN_PAGE") {
      try {
        sendResponse({ ok: true, data: scanPage() });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return false;
    }
    if (message && message.type === "TOGGLE_PANEL") {
      const existing = document.getElementById(PANEL_HOST_ID);
      if (existing) {
        existing.remove();
      } else {
        openFloatingPanel();
      }
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", openFloatingPanel, { once: true });
  } else {
    openFloatingPanel();
  }
})();
