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
      if (val === undefined || val === null) continue;
      if (key === "className") node.className = val;
      else if (key === "textContent") node.textContent = val;
      else if (key === "style" && typeof val === "string") node.setAttribute("style", val);
      else if (key.startsWith("on") && typeof val === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), val);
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

  const AGENT_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .cg-panel {
      pointer-events: auto;
      width: 340px;
      max-width: calc(100vw - 32px);
      max-height: 540px;
      display: flex;
      flex-direction: column;
      background: #0b0c10;
      color: #f3f4f6;
      border: 1px solid #262933;
      border-radius: 12px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 12px;
      line-height: 1.4;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.65);
      overflow: hidden;
    }
    .cg-panel.minimized { width: auto; max-height: none; }
    .cg-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      background: #11131a;
      border-bottom: 1px solid #232630;
    }
    .cg-panel.minimized .cg-header { border-bottom: none; }
    .cg-title { font-weight: 700; font-size: 13px; color: #ffffff; }
    .cg-controls { display: flex; gap: 5px; }
    .cg-icon-btn {
      background: #181b24;
      color: #cbd5e1;
      border: 1px solid #2e3340;
      border-radius: 5px;
      width: 22px;
      height: 22px;
      font-size: 12px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .cg-icon-btn:hover { background: #232836; color: #ffffff; }
    .cg-body { padding: 12px; overflow-y: auto; flex: 1; }
    .cg-panel.minimized .cg-body { display: none; }
    .cg-score-box {
      border-radius: 10px;
      padding: 10px;
      margin-bottom: 12px;
      background: #12141c;
      border: 1px solid #3f3418;
    }
    .cg-score-box.risk-low { border-color: rgba(34, 197, 94, 0.45); }
    .cg-score-box.risk-medium { border-color: rgba(234, 179, 8, 0.55); }
    .cg-score-box.risk-high { border-color: rgba(239, 68, 68, 0.55); }
    .cg-score-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 10px;
    }
    .cg-big-score { font-size: 20px; font-weight: 800; color: #ffffff; }
    .cg-risk-pill {
      font-size: 10.5px;
      font-weight: 700;
      padding: 3px 9px;
      border-radius: 999px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .pill-low { background: rgba(34, 197, 94, 0.16); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.45); }
    .pill-medium { background: rgba(234, 179, 8, 0.14); color: #facc15; border: 1px solid rgba(234, 179, 8, 0.5); }
    .pill-high { background: rgba(239, 68, 68, 0.16); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.5); }
    .cg-metrics-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 7px;
    }
    .cg-metric {
      background: #171a23;
      border: 1px solid #262a36;
      border-radius: 7px;
      padding: 7px 8px;
    }
    .cg-metric-lbl { font-size: 9.5px; text-transform: uppercase; color: #9ca3af; letter-spacing: 0.04em; }
    .cg-metric-val { font-size: 13px; font-weight: 800; color: #ffffff; margin: 2px 0; }
    .cg-metric-sub { font-size: 9.5px; color: #9ca3af; line-height: 1.3; }
    .cg-sec-hdr {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #9ca3af;
      margin: 10px 0 4px;
    }
    .cg-sec-sub { font-size: 11px; color: #9ca3af; margin: 0 0 8px; }
    .cg-finding { margin-bottom: 8px; }
    .cg-finding-title { font-weight: 700; font-size: 11.5px; color: #ffffff; margin-bottom: 4px; }
    .cg-quote {
      background: #141720;
      border: 1px solid #262a36;
      border-left: 2.5px solid #ef4444;
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 11px;
      color: #d1d5db;
      font-style: italic;
      word-break: break-word;
    }
    .cg-cat-card {
      background: #141720;
      border: 1px solid #262a36;
      border-radius: 8px;
      padding: 8px 9px;
      margin-bottom: 6px;
    }
    .cg-cat-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .cg-cat-name { font-weight: 600; font-size: 11.5px; color: #ffffff; }
    .cg-cat-badge {
      font-size: 10px;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 5px;
    }
    .badge-unknown { background: #1e222d; color: #9ca3af; border: 1px solid #323846; }
    .badge-detected { background: rgba(239, 68, 68, 0.16); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.45); }
    .badge-safe { background: rgba(34, 197, 94, 0.15); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.4); }
    .cg-cat-desc { font-size: 10.5px; color: #9ca3af; margin-top: 4px; }
    .cg-rec-box {
      background: #141720;
      border: 1px solid #262a36;
      border-radius: 8px;
      padding: 8px 10px;
      margin-top: 8px;
      font-size: 11px;
      color: #d1d5db;
    }
    .cg-btn {
      margin-top: 6px;
      background: #10b981;
      color: #052e16;
      border: none;
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      width: 100%;
    }
    .cg-btn:disabled { opacity: 0.6; cursor: default; }
    .cg-refs-toggle {
      margin-top: 8px;
      background: #141720;
      color: #cbd5e1;
      border: 1px solid #262a36;
      border-radius: 6px;
      padding: 5px 8px;
      font-size: 11px;
      cursor: pointer;
      width: 100%;
      text-align: left;
    }
    .cg-refs {
      display: none;
      margin-top: 6px;
      padding: 6px 8px;
      background: #11131a;
      border: 1px solid #262a36;
      border-radius: 6px;
      font-size: 10.5px;
      color: #9ca3af;
      word-break: break-all;
    }
    .cg-refs.open { display: block; }
    .cg-status { color: #cbd5e1; font-size: 11.5px; text-align: center; padding: 10px 4px; }
  `;

  function computeMetrics(scoreObj) {
    const overallScore = Math.max(0, Math.min(100, Number(scoreObj.risk_score ?? 0)));
    const dims = scoreObj.dimensions || [];
    const assessed = dims.filter((d) => d.status !== "unknown");
    const assessedWeight = assessed.reduce((sum, d) => sum + (d.weight || 0), 0);
    const earnedWeight = Number(scoreObj.earned_weight ?? 0);
    const assessedScore = assessedWeight > 0 ? Math.min(100, Math.round((earnedWeight / assessedWeight) * 100)) : 0;
    const coveragePct = dims.length > 0 ? Math.round((assessed.length / dims.length) * 100) : 0;
    const confidence = coveragePct >= 80 ? "High" : coveragePct >= 40 ? "Medium" : "Low";
    return { overallScore, assessedScore, coveragePct, confidence };
  }

  function riskClasses(level) {
    const l = String(level || "Low").toLowerCase();
    if (l === "high" || l === "critical") return { box: "risk-high", pill: "pill-high" };
    if (l === "medium") return { box: "risk-medium", pill: "pill-medium" };
    return { box: "risk-low", pill: "pill-low" };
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

    const minBtn = h("button", { className: "cg-icon-btn", title: "Minimize", textContent: "_" });
    const closeBtn = h("button", { className: "cg-icon-btn", title: "Close", textContent: "×" });
    const bodyEl = h(
      "div",
      { className: "cg-body" },
      h("div", { className: "cg-status", textContent: "Analyzing privacy policy & consent signals..." })
    );

    const panel = h(
      "div",
      { className: "cg-panel", role: "region", "aria-label": "ConsentGuard AI Agent" },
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

    function renderAgent(data, pageInfo) {
      clearEl(bodyEl);
      const scoreObj = data.privacy_score || {};
      const level = scoreObj.risk_level || "Low";
      const cls = riskClasses(level);
      const m = computeMetrics(scoreObj);

      bodyEl.appendChild(
        h(
          "div",
          { className: `cg-score-box ${cls.box}` },
          h(
            "div",
            { className: "cg-score-top" },
            h("span", { className: "cg-big-score", textContent: `${m.overallScore} / 100` }),
            h("span", { className: `cg-risk-pill ${cls.pill}`, textContent: `! ${level} RISK` })
          ),
          h(
            "div",
            { className: "cg-metrics-grid" },
            h(
              "div",
              { className: "cg-metric" },
              h("div", { className: "cg-metric-lbl", textContent: "Overall Score" }),
              h("div", { className: "cg-metric-val", textContent: `${m.overallScore} / 100` }),
              h("div", { className: "cg-metric-sub", textContent: "All 5 categories (unknown adds 0, not safe)." })
            ),
            h(
              "div",
              { className: "cg-metric" },
              h("div", { className: "cg-metric-lbl", textContent: "Assessed Score" }),
              h("div", { className: "cg-metric-val", textContent: `${m.assessedScore} / 100` }),
              h("div", { className: "cg-metric-sub", textContent: `Disclosed items only (${m.coveragePct}% covered).` })
            ),
            h(
              "div",
              { className: "cg-metric" },
              h("div", { className: "cg-metric-lbl", textContent: "Coverage" }),
              h("div", { className: "cg-metric-val", textContent: `${m.coveragePct}%` })
            ),
            h(
              "div",
              { className: "cg-metric" },
              h("div", { className: "cg-metric-lbl", textContent: "Confidence" }),
              h("div", { className: "cg-metric-val", textContent: m.confidence })
            )
          )
        )
      );

      const findings = data.policy_statements?.policy_findings || [];
      bodyEl.appendChild(h("div", { className: "cg-sec-hdr", textContent: "Top Findings" }));
      bodyEl.appendChild(
        h("p", {
          className: "cg-sec-sub",
          textContent: data.policy_statements?.policy_extracted
            ? "Findings from extracted privacy policy statements."
            : data.policy_statements?.extraction_error || "Findings from observed page consent text."
        })
      );

      if (findings.length) {
        findings.slice(0, 3).forEach((f) => {
          bodyEl.appendChild(
            h(
              "div",
              { className: "cg-finding" },
              h("div", { className: "cg-finding-title", textContent: `• ${f.title}` }),
              f.evidence
                ? h("div", { className: "cg-quote", textContent: `"${f.evidence}"` })
                : null
            )
          );
        });
      } else {
        bodyEl.appendChild(
          h("div", { className: "cg-cat-desc", textContent: "No major risk clauses detected." })
        );
      }

      const dims = scoreObj.dimensions || [];
      if (dims.length) {
        bodyEl.appendChild(
          h("div", { className: "cg-sec-hdr", textContent: "5 Privacy Risk Categories" })
        );
        dims.forEach((d) => {
          const badgeClass =
            d.status === "detected"
              ? "badge-detected"
              : d.status === "absent_disclosed"
              ? "badge-safe"
              : "badge-unknown";
          const badgeText =
            d.status === "detected"
              ? "▲ Risk Found"
              : d.status === "absent_disclosed"
              ? "Disclosed Safe"
              : "Not Specified";
          bodyEl.appendChild(
            h(
              "div",
              { className: "cg-cat-card" },
              h(
                "div",
                { className: "cg-cat-top" },
                h("span", { className: "cg-cat-name", textContent: d.label }),
                h("span", { className: `cg-cat-badge ${badgeClass}`, textContent: badgeText })
              ),
              h("div", { className: "cg-cat-desc", textContent: d.explanation })
            )
          );
        });
      }

      const recObj = data.recommendation || {};
      const canApproveReject =
        recObj.can_auto_execute_on_approval && findReliableRejectButton() !== null;
      const actionStatus = h("div", { className: "cg-cat-desc" });
      bodyEl.appendChild(
        h(
          "div",
          { className: "cg-rec-box" },
          h("div", { className: "cg-finding-title", textContent: "Recommendation" }),
          h("div", { textContent: recObj.reason || "Review consent settings before proceeding." }),
          canApproveReject
            ? h("button", {
                className: "cg-btn",
                textContent: "Approve & Reject All",
                onClick: (e) => {
                  const btn = findReliableRejectButton();
                  if (btn) {
                    btn.click();
                    e.currentTarget.disabled = true;
                    actionStatus.textContent = "Applied Reject All with your explicit approval.";
                  } else {
                    actionStatus.textContent = "Could not click banner reliably. Please act manually.";
                  }
                }
              })
            : h("div", {
                className: "cg-cat-desc",
                textContent: recObj.manual_guidance || "Please manage consent choices manually."
              }),
          actionStatus
        )
      );

      const refs = [pageInfo.url];
      if (data.policy_statements?.policy_url && data.policy_statements.policy_url !== pageInfo.url) {
        refs.push(data.policy_statements.policy_url);
      }
      const refsBox = h(
        "div",
        { className: "cg-refs" },
        refs.map((r) => h("div", { textContent: r }))
      );
      const refsBtn = h("button", {
        className: "cg-refs-toggle",
        textContent: "▸ Source References",
        onClick: () => {
          const open = refsBox.classList.toggle("open");
          refsBtn.textContent = open ? "▾ Source References" : "▸ Source References";
        }
      });
      bodyEl.appendChild(refsBtn);
      bodyEl.appendChild(refsBox);
    }

    async function run() {
      clearEl(bodyEl);
      bodyEl.appendChild(
        h("div", { className: "cg-status", textContent: "Analyzing privacy policy & consent signals..." })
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
        renderAgent(data, pageInfo);
      } catch (err) {
        clearEl(bodyEl);
        bodyEl.appendChild(
          h(
            "div",
            { className: "cg-status" },
            `Backend unavailable: ${err.message}`,
            h("br"),
            h("button", { className: "cg-btn", textContent: "Retry", onClick: run })
          )
        );
      }
    }

    run();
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
    document.addEventListener("DOMContentLoaded", openFloatingPanel, { once: true });
  } else {
    openFloatingPanel();
  }
})();
