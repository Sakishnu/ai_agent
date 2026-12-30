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
          width: 300px;
          max-width: calc(100vw - 32px);
          background: #000000;
          color: #ffffff;
          border: 1px solid #333333;
          border-radius: 10px;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 12px;
          line-height: 1.4;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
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
          padding: 8px 10px;
          border-bottom: 1px solid #222222;
        }
        .cg-panel.minimized .cg-header {
          border-bottom: none;
        }
        .cg-title {
          font-weight: 700;
          font-size: 12px;
          color: #ffffff;
        }
        .cg-controls {
          display: flex;
          gap: 4px;
        }
        .cg-icon-btn {
          background: transparent;
          color: #ffffff;
          border: 1px solid #333333;
          border-radius: 4px;
          width: 22px;
          height: 22px;
          font-size: 12px;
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
          padding: 10px;
        }
        .cg-panel.minimized .cg-body {
          display: none;
        }
        .cg-score-row {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          margin-bottom: 8px;
        }
        .cg-score {
          font-size: 18px;
          font-weight: 800;
          color: #ffffff;
        }
        .cg-level {
          font-size: 11px;
          color: #cccccc;
        }
        .cg-label {
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: #aaaaaa;
          margin: 8px 0 4px;
        }
        .cg-list {
          margin: 0;
          padding-left: 15px;
          color: #ffffff;
        }
        .cg-list li {
          margin-bottom: 3px;
        }
        .cg-rec {
          margin: 0;
          color: #ffffff;
        }
        .cg-refs-toggle {
          margin-top: 8px;
          background: transparent;
          color: #ffffff;
          border: 1px solid #333333;
          border-radius: 5px;
          padding: 4px 8px;
          font-size: 11px;
          cursor: pointer;
          width: 100%;
          text-align: left;
        }
        .cg-refs-toggle:hover {
          background: #141414;
        }
        .cg-refs {
          display: none;
          margin-top: 6px;
          padding: 6px;
          border: 1px solid #222222;
          border-radius: 5px;
          font-size: 11px;
          word-break: break-all;
          color: #dddddd;
        }
        .cg-refs.open {
          display: block;
        }
        .cg-status {
          color: #dddddd;
          margin: 4px 0;
        }
        .cg-retry {
          margin-top: 6px;
          background: #ffffff;
          color: #000000;
          border: none;
          border-radius: 4px;
          padding: 4px 10px;
          font-size: 11px;
          font-weight: 600;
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

    function renderResult(data, pageInfo) {
      const scoreObj = data.privacy_score || {};
      const policyFindings = data.policy_statements?.policy_findings || [];
      const topFindings = policyFindings.slice(0, 3);
      const findingsHtml = topFindings.length
        ? `<ul class="cg-list">${topFindings
            .map((f) => `<li>${escapeHtml(f.title)}</li>`)
            .join("")}</ul>`
        : `<p class="cg-rec">No major policy risk clauses detected (observed: ${escapeHtml(
            data.observed_behaviour?.third_party_scripts_count ?? 0
          )} 3rd-party scripts).</p>`;

      const recObj = data.recommendation || {};
      const recText = recObj.reason || "Review site privacy settings before granting consent.";
      const canApproveReject =
        recObj.can_auto_execute_on_approval && findReliableRejectButton() !== null;

      const refs = [pageInfo.url];
      if (data.policy_statements?.policy_url && data.policy_statements.policy_url !== pageInfo.url) {
        refs.push(data.policy_statements.policy_url);
      }

      bodyEl.innerHTML = `
        <div class="cg-score-row">
          <span class="cg-score">${escapeHtml(scoreObj.risk_score ?? 0)} / 100</span>
          <span class="cg-level">${escapeHtml(scoreObj.risk_level || "Low")} (${escapeHtml(
            scoreObj.score_label || "Prototype Estimate"
          )})</span>
        </div>
        <div class="cg-label">Top Findings</div>
        ${findingsHtml}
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
          ${refs.map((r) => `<div>${escapeHtml(r)}</div>`).join("")}
        </div>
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
