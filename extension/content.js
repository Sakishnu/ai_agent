/* ConsentGuard AI content script - extracts consent & privacy signals from the active page */

(() => {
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
      // Fallback: sample visible text from body if no explicit banner container matched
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

  const PANEL_HOST_ID = "consentguard-floating-panel-host";

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function createFloatingPanel() {
    if (document.getElementById(PANEL_HOST_ID)) {
      return;
    }
    if (!/^https?:/i.test(window.location.href)) {
      return;
    }

    const host = document.createElement("div");
    host.id = PANEL_HOST_ID;
    host.style.cssText =
      "position:fixed;bottom:16px;right:16px;z-index:2147483647;pointer-events:none;";

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
        }
        .cg-panel {
          pointer-events: auto;
          width: 328px;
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
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
          overflow: hidden;
        }
        .cg-panel.minimized {
          width: auto;
        }
        .cg-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 9px 12px;
          border-bottom: 1px solid #262626;
          flex-shrink: 0;
        }
        .cg-panel.minimized .cg-header {
          border-bottom: none;
        }
        .cg-title {
          font-weight: 700;
          font-size: 13px;
          color: #ffffff;
        }
        .cg-controls {
          display: flex;
          gap: 4px;
        }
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
        .cg-icon-btn:hover {
          background: #1a1a1a;
        }
        .cg-body {
          padding: 10px 12px 12px;
          overflow-y: auto;
        }
        .cg-panel.minimized .cg-body {
          display: none;
        }
        .cg-score-card {
          border-radius: 8px;
          padding: 10px;
          margin-bottom: 9px;
          border: 1px solid #52525b;
          background: #18181b;
        }
        .cg-score-card.cg-green {
          border-color: #22c55e;
          background: rgba(34, 197, 94, 0.14);
        }
        .cg-score-card.cg-yellow {
          border-color: #eab308;
          background: rgba(234, 179, 8, 0.14);
        }
        .cg-score-card.cg-red {
          border-color: #ef4444;
          background: rgba(239, 68, 68, 0.14);
        }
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
        .cg-subcats {
          display: flex;
          flex-wrap: wrap;
          gap: 4px;
          margin: 5px 0 3px;
        }
        .cg-subcat-tag {
          font-size: 10px;
          padding: 1px 6px;
          border-radius: 4px;
          background: #1f2937;
          border: 1px solid #4b5563;
          color: #f3f4f6;
        }
        .cg-score-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .cg-score {
          font-size: 20px;
          font-weight: 800;
          color: #ffffff;
        }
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
        .cg-meta-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 6px;
          margin-top: 8px;
          font-size: 11.5px;
          color: #e5e7eb;
        }
        .cg-meta-item {
          background: rgba(0, 0, 0, 0.35);
          border: 1px solid #333333;
          border-radius: 5px;
          padding: 4px 6px;
        }
        .cg-meta-key {
          display: block;
          font-size: 10px;
          text-transform: uppercase;
          color: #b3b3b3;
        }
        .cg-meta-val {
          font-weight: 700;
          color: #ffffff;
        }
        .cg-score-split {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 6px;
          margin-top: 8px;
        }
        .cg-score-box {
          background: rgba(0, 0, 0, 0.38);
          border: 1px solid #3f3f46;
          border-radius: 6px;
          padding: 6px 7px;
        }
        .cg-score-box-val {
          font-size: 16px;
          font-weight: 800;
          color: #ffffff;
          line-height: 1.15;
        }
        .cg-score-box-hint {
          font-size: 9.5px;
          color: #d4d4d8;
          margin-top: 2px;
          line-height: 1.25;
        }
        .cg-source-note {
          margin: 4px 0 6px;
          font-size: 11px;
          color: #d4d4d8;
          line-height: 1.35;
        }
        .cg-obs-note {
          margin: 3px 0 0;
          font-size: 10.5px;
          color: #d4d4d8;
          line-height: 1.35;
        }
        .cg-assessed-note {
          margin-top: 6px;
          font-size: 11px;
          color: #e5e7eb;
        }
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
        .cg-dim summary::-webkit-details-marker {
          display: none;
        }
        .cg-dim summary:hover {
          background: #171717;
        }
        .cg-dim-name {
          font-weight: 600;
        }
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
        .cg-dim-body {
          padding: 6px 8px 8px;
          border-top: 1px solid #222222;
          font-size: 11.5px;
          color: #e5e7eb;
        }
        .cg-ev-label {
          font-size: 10.5px;
          font-weight: 700;
          margin-top: 5px;
          color: #ffffff;
        }
        .cg-list {
          margin: 0;
          padding-left: 16px;
          color: #ffffff;
          font-size: 12px;
        }
        .cg-list li {
          margin-bottom: 5px;
        }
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
        .cg-dim-rec {
          margin: 6px 0 0;
          color: #d4d4d8;
          font-size: 11px;
        }
        .cg-rec {
          margin: 0;
          color: #ffffff;
          font-size: 12px;
        }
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
        .cg-refs-toggle:hover {
          background: #171717;
        }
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
        .cg-refs.open {
          display: block;
        }
        .cg-status {
          color: #d4d4d8;
          margin: 4px 0;
          font-size: 11.5px;
        }
        .cg-disclaimer {
          margin-top: 8px;
          padding-top: 6px;
          border-top: 1px solid #222222;
          font-size: 10.5px;
          color: #a1a1aa;
        }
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
      </style>
      <div class="cg-panel" role="region" aria-label="ConsentGuard AI Summary">
        <div class="cg-header">
          <span class="cg-title">ConsentGuard AI</span>
          <div class="cg-controls">
            <button class="cg-icon-btn" id="cg-min-btn" title="Minimize" aria-label="Minimize panel">_</button>
            <button class="cg-icon-btn" id="cg-close-btn" title="Close" aria-label="Close panel">&times;</button>
          </div>
        </div>
        <div class="cg-body" id="cg-body">
          <div class="cg-status">Analyzing privacy &amp; consent risks...</div>
        </div>
      </div>
    `;

    (document.body || document.documentElement).appendChild(host);

    const panel = shadow.querySelector(".cg-panel");
    const bodyEl = shadow.getElementById("cg-body");
    const minBtn = shadow.getElementById("cg-min-btn");
    const closeBtn = shadow.getElementById("cg-close-btn");

    minBtn.addEventListener("click", () => {
      const isMin = panel.classList.toggle("minimized");
      minBtn.textContent = isMin ? "+" : "_";
      minBtn.title = isMin ? "Expand" : "Minimize";
    });

    closeBtn.addEventListener("click", () => {
      host.remove();
    });

    function renderLoading() {
      bodyEl.innerHTML = `<div class="cg-status">Analyzing privacy &amp; consent risks...</div>`;
    }

    function renderError(message) {
      bodyEl.innerHTML = `
        <div class="cg-status">${escapeHtml(message)}</div>
        <button class="cg-retry" id="cg-retry-btn">Retry</button>
      `;
      shadow.getElementById("cg-retry-btn").addEventListener("click", runPanelAnalysis);
    }

    function findReliableRejectButton() {
      const banners = collectBannerContainers();
      for (const root of banners) {
        const buttons = root.querySelectorAll("button, [role='button'], input[type='button']");
        for (const btn of buttons) {
          if (!isVisible(btn)) continue;
          const label = (btn.innerText || btn.value || btn.getAttribute("aria-label") || "").trim();
          if (REJECT_PATTERN.test(label)) {
            return btn;
          }
        }
      }
      return null;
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

    function getScorecardVisual(scoreObj) {
      const coveragePct = typeof scoreObj.coverage_percent === "number" ? scoreObj.coverage_percent : 0;
      const isUnassessed = coveragePct === 0 || scoreObj.confidence_level === "insufficient_data";
      if (isUnassessed) {
        return {
          colorClass: "",
          badgeText: "",
          isUnassessed: true
        };
      }
      const color = scoreObj.scorecard_color;
      if (color === "red") {
        return {
          colorClass: "cg-red",
          badgeText: `▲ ${scoreObj.scorecard_level || "HIGH RISK"}`,
          isUnassessed: false
        };
      }
      if (color === "yellow") {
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

    function normalizeComparableUrl(raw) {
      try {
        const u = new URL(raw);
        return `${u.origin}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
      } catch {
        return String(raw || "").trim().replace(/\/+$/, "").toLowerCase();
      }
    }

    function getEvidenceSourceLabel(scoreSource) {
      if (scoreSource === "privacy_policy") return "Policy excerpt";
      if (scoreSource === "observed_text_fallback") return "Observed page text (not confirmed full policy)";
      return "Submitted text excerpt";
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

    function renderDimensionRow(dim, scoreSource) {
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
      const subCatsHtml = subCats.length
        ? `<div class="cg-subcats">${subCats
            .map((sc) => `<span class="cg-subcat-tag">${escapeHtml(sc)}</span>`)
            .join("")}</div>`
        : "";

      const evSourceLabel = getEvidenceSourceLabel(scoreSource);
      let evidenceHtml = "";
      if (dim.has_conflict) {
        const riskItems = (dim.risk_evidence || [])
          .map((e) => `<div class="cg-evidence cg-ev-risk">&ldquo;${escapeHtml(e)}&rdquo;</div>`)
          .join("");
        const safeItems = (dim.safe_evidence || [])
          .map((e) => `<div class="cg-evidence cg-ev-safe">&ldquo;${escapeHtml(e)}&rdquo;</div>`)
          .join("");
        evidenceHtml = `
          <div class="cg-ev-label">Risk-indicating ${escapeHtml(evSourceLabel.toLowerCase())}:</div>
          ${riskItems || `<div class="cg-evidence cg-ev-risk">No direct risk excerpt returned.</div>`}
          <div class="cg-ev-label">Limiting ${escapeHtml(evSourceLabel.toLowerCase())}:</div>
          ${safeItems || `<div class="cg-evidence cg-ev-safe">No direct limiting excerpt returned.</div>`}
        `;
      } else if (dim.evidence && dim.evidence.length) {
        const evClass = dim.status === "absent_disclosed" ? "cg-ev-safe" : "cg-ev-risk";
        evidenceHtml = `
          <div class="cg-ev-label">${escapeHtml(evSourceLabel)}:</div>
          ${dim.evidence
            .map((e) => `<div class="cg-evidence ${evClass}">&ldquo;${escapeHtml(e)}&rdquo;</div>`)
            .join("")}
        `;
      } else if (dim.status === "detected") {
        evidenceHtml = `<div class="cg-evidence cg-ev-risk">No direct excerpt was returned for this category.</div>`;
      }

      const recLabel = dim.has_conflict
        ? "Review:"
        : dim.status === "detected"
        ? "Action:"
        : dim.status === "unknown"
        ? "Verify (Missing Disclosure):"
        : "Note:";
      const openAttr = dim.has_conflict || dim.status === "detected" ? " open" : "";
      return `
        <details class="cg-dim"${openAttr}>
          <summary>
            <span class="cg-dim-name">${escapeHtml(dim.label)}</span>
            <span class="cg-dim-badge ${badgeClass}">${escapeHtml(badgeText)}</span>
          </summary>
          <div class="cg-dim-body">
            <div>${escapeHtml(dim.explanation)}</div>
            ${subCatsHtml}
            ${evidenceHtml}
            ${dim.recommendation ? `<p class="cg-dim-rec"><strong>${escapeHtml(recLabel)}</strong> ${escapeHtml(dim.recommendation)}</p>` : ""}
          </div>
        </details>
      `;
    }

    function renderResult(data, pageInfo) {
      const scoreObj = data.privacy_score || {};
      const visual = getScorecardVisual(scoreObj);
      const coveragePct = typeof scoreObj.coverage_percent === "number" ? scoreObj.coverage_percent : 0;
      const confidenceText = formatConfidenceLabel(scoreObj.confidence_level);
      const scoreSource = scoreObj.score_source || "observed_text_fallback";
      const sourceText = formatSourceLabel(scoreSource);
      const policyExtracted = Boolean(data.policy_statements?.policy_extracted);
      const isFallback = scoreSource === "observed_text_fallback" || !policyExtracted;
      const dimensions = Array.isArray(scoreObj.dimensions) ? scoreObj.dimensions : [];
      const dimensionsHtml = dimensions.length
        ? dimensions.map((d) => renderDimensionRow(d, scoreSource)).join("")
        : `<p class="cg-status">No category breakdown available.</p>`;

      const conflictCount = Number(scoreObj.conflict_count || 0);
      const conflictBannerHtml = conflictCount > 0
        ? `<div class="cg-conflict-alert"><strong>⚠ ${escapeHtml(conflictCount)} Conflicting Statement(s)</strong> — Text contains both risk and limiting statements. Please review (does not prove deception).</div>`
        : "";

      const overallScoreText = `${scoreObj.risk_score ?? 0} / 100`;
      const hasAssessedScore = typeof scoreObj.assessed_risk_score === "number";
      const assessedScoreHtml = hasAssessedScore
        ? `<div class="cg-score-box">
             <span class="cg-meta-key">Assessed Score</span>
             <div class="cg-score-box-val">${escapeHtml(scoreObj.assessed_risk_score)} / 100</div>
             <div class="cg-score-box-hint">Disclosed items only (${escapeHtml(coveragePct)}% covered).</div>
           </div>`
        : "";

      const extractionError = String(data.policy_statements?.extraction_error || "").trim();
      const hasExtractionFailure = !policyExtracted && Boolean(extractionError);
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
      const unassessedErrorHtml = hasExtractionFailure
        ? `<div class="cg-evidence cg-ev-risk" style="margin-top:6px;"><strong>Error:</strong> ${escapeHtml(extractionError)}</div>`
        : "";

      const scoreSummaryHtml = visual.isUnassessed
        ? `<div class="cg-unassessed-card" role="status" aria-live="polite">
             <div><strong>${escapeHtml(unassessedTitle)}</strong></div>
             <div class="cg-obs-note" style="margin-top:4px;">${escapeHtml(unassessedDetail)}</div>
             ${unassessedErrorHtml}
             <div class="cg-meta-grid">
               <div class="cg-meta-item">
                 <span class="cg-meta-key">Coverage</span>
                 <span class="cg-meta-val">${escapeHtml(coveragePct)}%</span>
               </div>
               <div class="cg-meta-item">
                 <span class="cg-meta-key">Confidence</span>
                 <span class="cg-meta-val">${escapeHtml(confidenceText)}</span>
               </div>
             </div>
           </div>`
        : `<div class="cg-score-card ${visual.colorClass}" role="status" aria-live="polite">
             <div class="cg-score-row">
               <span class="cg-score">${escapeHtml(overallScoreText)}</span>
               <span class="cg-risk-pill ${visual.colorClass}">${escapeHtml(visual.badgeText)}</span>
             </div>
             <div class="cg-score-split">
               <div class="cg-score-box">
                 <span class="cg-meta-key">Overall Score</span>
                 <div class="cg-score-box-val">${escapeHtml(overallScoreText)}</div>
                 <div class="cg-score-box-hint">All 5 categories (unknown adds 0, not safe).</div>
               </div>
               ${assessedScoreHtml}
             </div>
             <div class="cg-meta-grid">
               <div class="cg-meta-item">
                 <span class="cg-meta-key">Coverage</span>
                 <span class="cg-meta-val">${escapeHtml(coveragePct)}%</span>
               </div>
               <div class="cg-meta-item">
                 <span class="cg-meta-key">Confidence</span>
                 <span class="cg-meta-val">${escapeHtml(confidenceText)}</span>
               </div>
             </div>
           </div>`;

      // Top Findings generated directly from the 5 privacy-risk dimension results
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

      let findingsHtml = "";
      if (topDims.length > 0) {
        const originNote = isFallback
          ? `<p class="cg-source-note">Observation-based findings from page text — full privacy policy was not confirmed.</p>`
          : `<p class="cg-source-note">Findings from extracted privacy policy statements.</p>`;
        findingsHtml = `${originNote}<ul class="cg-list">${topDims
          .map((d) => {
            const snippet = (d.risk_evidence && d.risk_evidence[0]) || (d.evidence && d.evidence[0]) || "";
            const tag = d.has_conflict ? " (Conflicting statements)" : "";
            return `<li><div><strong>${escapeHtml(d.label)}</strong>${escapeHtml(tag)}</div>${
              snippet ? `<div class="cg-evidence cg-ev-risk">&ldquo;${escapeHtml(snippet)}&rdquo;</div>` : ""
            }</li>`;
          })
          .join("")}</ul>`;
      } else if (visual.isUnassessed) {
        if (hasActionableObs) {
          findingsHtml = `<p class="cg-source-note">Policy disclosures were unavailable. Website observations only (not confirmed policy violations):</p>
            <ul class="cg-list">${obsNotes.slice(0, 3).map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>`;
        } else {
          findingsHtml = `<p class="cg-rec">No privacy statements were available to confirm risks or safety.</p>`;
        }
      } else if (Number(scoreObj.unknown_count || 0) > 0) {
        findingsHtml = `<p class="cg-rec">No risk statements were matched in disclosed items; ${escapeHtml(
          scoreObj.unknown_count
        )} category/categories remain unspecified (not verified safe).</p>`;
      } else {
        findingsHtml = `<p class="cg-rec">All 5 privacy categories were explicitly limited in the disclosed text.</p>`;
      }

      const observedSummaryHtml = obsNotes.length
        ? `<div class="cg-label">Website Observations (Separate)</div>
           <ul class="cg-list">${obsNotes.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>
           <p class="cg-obs-note">Observed website behaviour is kept separate from privacy policy statements and does not prove policy violations.</p>`
        : "";

      const recObj = data.recommendation || {};
      const recText = recObj.reason || "Review site privacy settings before granting consent.";
      const canApproveReject =
        recObj.can_auto_execute_on_approval && findReliableRejectButton() !== null;

      const rawPolicyUrl = data.policy_statements?.policy_url || "";
      const hasDistinctPolicyUrl =
        Boolean(policyExtracted && rawPolicyUrl) &&
        normalizeComparableUrl(rawPolicyUrl) !== normalizeComparableUrl(pageInfo.url);

      const refsHtml = hasDistinctPolicyUrl
        ? `<div><strong>Privacy policy analysed:</strong> ${escapeHtml(rawPolicyUrl)}</div>
           <div style="margin-top:4px;"><strong>Website scanned:</strong> ${escapeHtml(pageInfo.url)}</div>`
        : hasExtractionFailure
        ? `<div><strong>Website scanned:</strong> ${escapeHtml(pageInfo.url)}</div>
           <div style="margin-top:4px;"><strong>Privacy policy analysed:</strong> Retrieval failed (${escapeHtml(extractionError)}).</div>`
        : `<div><strong>Website scanned:</strong> ${escapeHtml(pageInfo.url)}</div>
           <div style="margin-top:4px;"><strong>Privacy policy analysed:</strong> Not retrieved during this scan (page text analysed as fallback).</div>`;

      bodyEl.innerHTML = `
        ${scoreSummaryHtml}
        ${conflictBannerHtml}
        <div class="cg-label">Top Findings</div>
        ${findingsHtml}
        <div class="cg-label">5 Privacy Risk Categories</div>
        ${dimensionsHtml}
        ${observedSummaryHtml}
        <div class="cg-label">Recommendation</div>
        <p class="cg-rec">${escapeHtml(recText)}</p>
        ${
          canApproveReject
            ? `<button class="cg-retry" id="cg-approve-reject-btn">Approve &amp; Reject All</button>`
            : `<p class="cg-status" style="margin-top:6px;">${escapeHtml(
                recObj.manual_guidance || "Please manage consent choices manually."
              )}</p>`
        }
        <div id="cg-action-status" class="cg-status"></div>
        <button class="cg-refs-toggle" id="cg-refs-toggle" aria-expanded="false">&#9656; Source References</button>
        <div class="cg-refs" id="cg-refs">
          ${refsHtml}
          <div style="margin-top:4px;"><strong>Source type:</strong> ${escapeHtml(sourceText)}</div>
        </div>
        <div class="cg-disclaimer">${escapeHtml(scoreObj.score_label || "Prototype Estimate")} &bull; Not legal advice.</div>
      `;

      const approveBtn = shadow.getElementById("cg-approve-reject-btn");
      if (approveBtn) {
        approveBtn.addEventListener("click", () => {
          const rejectBtn = findReliableRejectButton();
          const statusEl = shadow.getElementById("cg-action-status");
          if (rejectBtn) {
            rejectBtn.click();
            approveBtn.disabled = true;
            statusEl.textContent = "Applied Reject All with your explicit approval.";
          } else {
            statusEl.textContent =
              "Banner control could not be clicked reliably. Please act manually.";
          }
        });
      }

      const toggleBtn = shadow.getElementById("cg-refs-toggle");
      const refsBox = shadow.getElementById("cg-refs");
      toggleBtn.addEventListener("click", () => {
        const isOpen = refsBox.classList.toggle("open");
        toggleBtn.setAttribute("aria-expanded", String(isOpen));
        toggleBtn.innerHTML = isOpen ? "&#9662; Source References" : "&#9656; Source References";
      });
    }

    function runPanelAnalysis() {
      renderLoading();
      const pageInfo = scanPage();
      const agentPayload = {
        url: pageInfo.url,
        page_title: pageInfo.page_title,
        observed_text: pageInfo.text,
        signals: pageInfo.signals,
        privacy_policy_url: pageInfo.privacy_policy_url,
        banner_action_available: pageInfo.banner_action_available
      };
      chrome.runtime.sendMessage(
        { type: "RUN_AGENT_WORKFLOW", payload: agentPayload },
        (response) => {
          if (chrome.runtime.lastError) {
            renderError("Extension error: " + chrome.runtime.lastError.message);
            return;
          }
          if (!response || !response.ok) {
            renderError(
              response?.error ||
                "Could not connect to ConsentGuard AI backend (http://127.0.0.1:8000)."
            );
            return;
          }
          renderResult(response.data, pageInfo);
        }
      );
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
    }
    return false;
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", createFloatingPanel, { once: true });
  } else {
    createFloatingPanel();
  }
})();
