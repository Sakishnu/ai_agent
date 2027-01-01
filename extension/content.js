/* ConsentGuard AI content script - Trusted-Types-safe floating agent with AI robot assistant */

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
  const SVG_NS = "http://www.w3.org/2000/svg";

  let panelController = null;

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

  function svgEl(tag, attrs = {}, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, val] of Object.entries(attrs || {})) {
      if (val === undefined || val === null || val === false) continue;
      if (key === "className") node.setAttribute("class", String(val));
      else if (key === "textContent") node.textContent = String(val);
      else node.setAttribute(key, String(val));
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      node.appendChild(child);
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

  function getRobotEmotion(score) {
    if (typeof score !== "number" || Number.isNaN(score)) return "confused";
    if (score <= 20) return "happy";
    if (score <= 40) return "relaxed";
    if (score <= 60) return "curious";
    if (score <= 75) return "worried";
    if (score <= 90) return "shocked";
    return "critical";
  }

  function getRobotBubbleMessage(score, emotion, topFinding, customMessage) {
    if (customMessage) return customMessage;
    if (emotion === "confused") {
      return "Hmm, I couldn't assess this policy yet. Click me to view details or retry!";
    }
    const prefix = `${score}% risk`;
    switch (emotion) {
      case "happy":
        return `${prefix} — Looks low risk in disclosed items!`;
      case "relaxed":
        return `${prefix} — Mild risk noted. Tap me for details.`;
      case "curious":
        return topFinding
          ? `${prefix} — Noticed: ${topFinding}`
          : `${prefix} — Worth a quick look!`;
      case "worried":
        return topFinding
          ? `${prefix} — Watch out: ${topFinding}`
          : `${prefix} — Several privacy risks found.`;
      case "shocked":
        return topFinding
          ? `${prefix} — Whoa! ${topFinding}`
          : `${prefix} — High risk detected! Tap me!`;
      case "critical":
        return topFinding
          ? `${prefix} — ALERT! ${topFinding}`
          : `${prefix} — High privacy risk! Tap me!`;
      default:
        return `${prefix} — Privacy check complete.`;
    }
  }

  function buildRobotSvgNode(emotion) {
    const screenGlowMap = {
      happy: "#00f5ff",
      relaxed: "#22d3ee",
      curious: "#38bdf8",
      confused: "#a78bfa",
      worried: "#facc15",
      shocked: "#fb923c",
      critical: "#ff4d6d"
    };
    const glow = screenGlowMap[emotion] || "#00f5ff";

    const eyeNodes = [];
    const mouthNodes = [];
    let chestIcon = svgEl("path", {
      d: "M50 86.2c-2.6-2.2-5.2-4.3-5.2-6.8 0-1.9 1.5-3.2 3.2-3.2 1.1 0 1.7.6 2 1.3.3-.7.9-1.3 2-1.3 1.7 0 3.2 1.3 3.2 3.2 0 2.5-2.6 4.6-5.2 6.8z",
      fill: "url(#cg-scan-fill)"
    });

    switch (emotion) {
      case "happy":
        eyeNodes.push(
          svgEl("rect", { x: 37, y: 39, width: 9, height: 13, rx: 4.5, fill: "url(#cg-scan-fill)" }),
          svgEl("rect", { x: 54, y: 39, width: 9, height: 13, rx: 4.5, fill: "url(#cg-scan-fill)" })
        );
        mouthNodes.push(svgEl("path", { d: "M46 54.5c1.5 2.4 6.5 2.4 8 0z", fill: "url(#cg-scan-fill)" }));
        break;
      case "relaxed":
        eyeNodes.push(
          svgEl("path", { d: "M36.5 46.5c2-3.2 7-3.2 9 0", stroke: glow, "stroke-width": 3.4, "stroke-linecap": "round", fill: "none" }),
          svgEl("path", { d: "M54.5 46.5c2-3.2 7-3.2 9 0", stroke: glow, "stroke-width": 3.4, "stroke-linecap": "round", fill: "none" })
        );
        mouthNodes.push(
          svgEl("path", { d: "M46 54.5c2 2.2 6 2.2 8 0", stroke: glow, "stroke-width": 2.4, "stroke-linecap": "round", fill: "none" })
        );
        break;
      case "curious":
        eyeNodes.push(
          svgEl("rect", { x: 37.5, y: 40.5, width: 8.2, height: 10, rx: 4.1, fill: "url(#cg-scan-fill)" }),
          svgEl("rect", { x: 53.5, y: 37.5, width: 10, height: 14, rx: 5, fill: "url(#cg-scan-fill)" })
        );
        mouthNodes.push(svgEl("circle", { cx: 51, cy: 55.5, r: 2.2, fill: "url(#cg-scan-fill)" }));
        break;
      case "confused":
        eyeNodes.push(
          svgEl("path", { d: "M37 44l8 3", stroke: glow, "stroke-width": 3, "stroke-linecap": "round" }),
          svgEl("circle", { cx: 58.5, cy: 45, r: 4.8, fill: "url(#cg-scan-fill)" }),
          svgEl("text", { x: 68, y: 33, "font-size": 9, "font-weight": 800, fill: glow, textContent: "?" })
        );
        mouthNodes.push(
          svgEl("path", { d: "M45 55.5c1.8-1.5 3.4 1.5 5 0s3.2-1.5 5 0", stroke: glow, "stroke-width": 2.2, "stroke-linecap": "round", fill: "none" })
        );
        break;
      case "worried":
        eyeNodes.push(
          svgEl("path", { d: "M36.5 42.5l9-2.2", stroke: glow, "stroke-width": 2.2, "stroke-linecap": "round" }),
          svgEl("path", { d: "M63.5 42.5l-9-2.2", stroke: glow, "stroke-width": 2.2, "stroke-linecap": "round" }),
          svgEl("rect", { x: 38, y: 43.5, width: 7.5, height: 9, rx: 3.7, fill: "url(#cg-scan-fill)" }),
          svgEl("rect", { x: 54.5, y: 43.5, width: 7.5, height: 9, rx: 3.7, fill: "url(#cg-scan-fill)" })
        );
        mouthNodes.push(
          svgEl("path", { d: "M45.5 56.5c2.2-2.2 6.8-2.2 9 0", stroke: glow, "stroke-width": 2.4, "stroke-linecap": "round", fill: "none" })
        );
        break;
      case "shocked":
        eyeNodes.push(
          svgEl("circle", { cx: 41.5, cy: 44.5, r: 5.6, fill: "url(#cg-scan-fill)" }),
          svgEl("circle", { cx: 58.5, cy: 44.5, r: 5.6, fill: "url(#cg-scan-fill)" }),
          svgEl("circle", { cx: 41.5, cy: 44.5, r: 2, fill: "#090d12" }),
          svgEl("circle", { cx: 58.5, cy: 44.5, r: 2, fill: "#090d12" })
        );
        mouthNodes.push(svgEl("ellipse", { cx: 50, cy: 56, rx: 3.4, ry: 4.1, fill: "url(#cg-scan-fill)" }));
        break;
      case "critical":
        eyeNodes.push(
          svgEl("path", { d: "M35.5 39.5l10 3.5", stroke: glow, "stroke-width": 2.8, "stroke-linecap": "round" }),
          svgEl("path", { d: "M64.5 39.5l-10 3.5", stroke: glow, "stroke-width": 2.8, "stroke-linecap": "round" }),
          svgEl("rect", { x: 37.5, y: 43, width: 8.5, height: 8, rx: 2.5, fill: "url(#cg-scan-fill)" }),
          svgEl("rect", { x: 54, y: 43, width: 8.5, height: 8, rx: 2.5, fill: "url(#cg-scan-fill)" })
        );
        mouthNodes.push(
          svgEl("path", {
            d: "M43 56l2.5-2.5 2.5 2.5 2.5-2.5 2.5 2.5 2.5-2.5",
            stroke: glow,
            "stroke-width": 2.2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            fill: "none"
          })
        );
        chestIcon = svgEl("path", {
          d: "M50 75.5l1.2 6h-2.4l1.2-6zm0 8.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z",
          fill: glow
        });
        break;
      case "dragging":
        eyeNodes.push(
          svgEl("path", {
            d: "M37 41.5l7.5 4.2-7.5 4.2",
            stroke: glow,
            "stroke-width": 3,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            fill: "none"
          }),
          svgEl("path", {
            d: "M63 41.5l-7.5 4.2 7.5 4.2",
            stroke: glow,
            "stroke-width": 3,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            fill: "none"
          })
        );
        mouthNodes.push(
          svgEl("path", {
            d: "M44 55.5c2 3.2 4 3.2 6 0s4-3.2 6 0",
            stroke: glow,
            "stroke-width": 2.6,
            "stroke-linecap": "round",
            fill: "none"
          })
        );
        break;
    }

    return svgEl(
      "svg",
      { className: "cg-robot-svg", viewBox: "0 0 100 106", "aria-hidden": "true" },
      svgEl(
        "defs",
        {},
        svgEl(
          "radialGradient",
          { id: "cg-body-grad", cx: "38%", cy: "30%", r: "68%" },
          svgEl("stop", { offset: "0%", "stop-color": "#ffffff" }),
          svgEl("stop", { offset: "70%", "stop-color": "#e9eff5" }),
          svgEl("stop", { offset: "100%", "stop-color": "#cbd5e1" })
        ),
        svgEl(
          "radialGradient",
          { id: "cg-screen-grad", cx: "50%", cy: "35%", r: "65%" },
          svgEl("stop", { offset: "0%", "stop-color": "#1f2937" }),
          svgEl("stop", { offset: "60%", "stop-color": "#0b0f14" }),
          svgEl("stop", { offset: "100%", "stop-color": "#030508" })
        ),
        svgEl(
          "linearGradient",
          { id: "cg-scan-fill", x1: 0, y1: 0, x2: 0, y2: 1 },
          svgEl("stop", { offset: "0%", "stop-color": glow }),
          svgEl("stop", { offset: "100%", "stop-color": glow, "stop-opacity": "0.82" })
        ),
        svgEl(
          "filter",
          { id: "cg-cyan-glow", x: "-30%", y: "-30%", width: "160%", height: "160%" },
          svgEl("feGaussianBlur", { stdDeviation: "1.8", result: "blur" }),
          svgEl("feMerge", {}, svgEl("feMergeNode", { in: "blur" }), svgEl("feMergeNode", { in: "SourceGraphic" }))
        )
      ),
      svgEl(
        "g",
        { className: "cg-robot-float" },
        svgEl("path", {
          className: "cg-robot-arm-left",
          d: "M36 73C26 70 15 65 9 63c-2.5-.8-2.8-2.6-.2-2.7 9-.3 21 3 29 9.5 1.5 1.2.4 3.9-1.8 3.2z",
          fill: "url(#cg-body-grad)"
        }),
        svgEl("path", {
          className: "cg-robot-arm-right",
          d: "M64 73c10-2 20 8 24 18 .9 2.2-.8 3.3-2.5 1.8-7.5-6.6-15-12-21-15.5-1.6-1-2.1-3.9-.5-4.3z",
          fill: "url(#cg-body-grad)"
        }),
        svgEl("ellipse", { cx: 50, cy: 83, rx: 14.5, ry: 16, fill: "url(#cg-body-grad)" }),
        svgEl("circle", { cx: 50, cy: 80.5, r: 8.2, fill: "url(#cg-screen-grad)", stroke: "#334155", "stroke-width": 0.6 }),
        svgEl("g", { filter: "url(#cg-cyan-glow)" }, chestIcon),
        svgEl(
          "g",
          { className: "cg-robot-head" },
          svgEl("line", { x1: 50, y1: 18, x2: 50, y2: 9.5, stroke: "#e2e8f0", "stroke-width": 2.2, "stroke-linecap": "round" }),
          svgEl("circle", {
            className: "cg-antenna-tip",
            cx: 50,
            cy: 7.5,
            r: 4,
            fill: "url(#cg-body-grad)",
            stroke: emotion === "critical" ? "#ff4d6d" : "#dbeafe",
            "stroke-width": emotion === "critical" ? 1.6 : 0.6
          }),
          svgEl("ellipse", { cx: 50, cy: 44, rx: 28, ry: 25.5, fill: "url(#cg-body-grad)" }),
          svgEl("ellipse", { cx: 50, cy: 45.5, rx: 21.5, ry: 18.2, fill: "url(#cg-screen-grad)", stroke: "#334155", "stroke-width": 0.8 }),
          svgEl("path", { d: "M35 37c4-6 11-9 19-8.5-7 1-13 4.5-19 8.5z", fill: "#ffffff", "fill-opacity": 0.16 }),
          svgEl("g", { className: "cg-robot-eyes", filter: "url(#cg-cyan-glow)" }, ...eyeNodes),
          svgEl("g", { filter: "url(#cg-cyan-glow)" }, ...mouthNodes)
        )
      )
    );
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
    .cg-dock {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
      pointer-events: none;
    }
    .cg-panel {
      --cg-accent: #38bdf8;
      --cg-accent-rgb: 56, 189, 248;
      display: none;
      pointer-events: auto;
      width: 344px;
      max-width: calc(100vw - 32px);
      max-height: calc(80vh - 96px);
      flex-direction: column;
      background:
        radial-gradient(circle at 15% 0%, rgba(var(--cg-accent-rgb), 0.18), transparent 55%),
        radial-gradient(circle at 100% 100%, rgba(var(--cg-accent-rgb), 0.10), transparent 50%),
        linear-gradient(160deg, rgba(15, 23, 42, 0.88) 0%, rgba(9, 13, 28, 0.94) 100%);
      backdrop-filter: blur(18px) saturate(140%);
      -webkit-backdrop-filter: blur(18px) saturate(140%);
      color: #f8fafc;
      border: 1.25px solid rgba(var(--cg-accent-rgb), 0.45);
      border-radius: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 12.5px;
      line-height: 1.45;
      box-shadow:
        0 16px 40px rgba(0, 0, 0, 0.5),
        0 0 24px rgba(var(--cg-accent-rgb), 0.22),
        inset 0 1px 0 rgba(255, 255, 255, 0.14);
      overflow: hidden;
      transition:
        border-color 0.35s ease,
        box-shadow 0.35s ease,
        background 0.35s ease;
    }
    .cg-panel[data-emotion="happy"] { --cg-accent: #00f5ff; --cg-accent-rgb: 0, 245, 255; }
    .cg-panel[data-emotion="relaxed"] { --cg-accent: #22d3ee; --cg-accent-rgb: 34, 211, 238; }
    .cg-panel[data-emotion="curious"] { --cg-accent: #38bdf8; --cg-accent-rgb: 56, 189, 248; }
    .cg-panel[data-emotion="confused"] { --cg-accent: #a78bfa; --cg-accent-rgb: 167, 139, 250; }
    .cg-panel[data-emotion="worried"] { --cg-accent: #facc15; --cg-accent-rgb: 250, 204, 21; }
    .cg-panel[data-emotion="shocked"] { --cg-accent: #fb923c; --cg-accent-rgb: 251, 146, 60; }
    .cg-panel[data-emotion="critical"] {
      --cg-accent: #ff4d6d;
      --cg-accent-rgb: 255, 77, 109;
      box-shadow:
        0 16px 40px rgba(0, 0, 0, 0.55),
        0 0 30px rgba(255, 77, 109, 0.38),
        inset 0 1px 0 rgba(255, 255, 255, 0.16);
    }
    .cg-panel.open {
      display: flex;
      animation: cg-panel-in 0.22s ease-out;
    }
    .cg-panel.minimized { width: auto; max-height: none; }
    @keyframes cg-panel-in {
      from { opacity: 0; transform: translateY(8px) scale(0.97); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .cg-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 14px;
      background: linear-gradient(90deg, rgba(var(--cg-accent-rgb), 0.12), rgba(255, 255, 255, 0.02));
      border-bottom: 1px solid rgba(var(--cg-accent-rgb), 0.2);
      transition: border-color 0.35s ease, background 0.35s ease;
      flex-shrink: 0;
    }
    .cg-panel.minimized .cg-header { border-bottom: none; }
    .cg-title-wrap { display: flex; align-items: center; gap: 8px; }
    .cg-title-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--cg-accent);
      box-shadow: 0 0 10px var(--cg-accent);
      transition: background 0.35s ease, box-shadow 0.35s ease;
      flex-shrink: 0;
    }
    .cg-title { font-weight: 700; font-size: 13px; letter-spacing: 0.02em; color: #f8fafc; }
    .cg-controls { display: flex; gap: 6px; }
    .cg-icon-btn {
      background: rgba(255, 255, 255, 0.06);
      color: #e2e8f0;
      border: 1px solid rgba(var(--cg-accent-rgb), 0.28);
      border-radius: 8px;
      width: 24px;
      height: 24px;
      font-size: 12px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: background 0.2s ease, border-color 0.25s ease, color 0.2s ease;
    }
    .cg-icon-btn:hover {
      background: rgba(var(--cg-accent-rgb), 0.2);
      border-color: rgba(var(--cg-accent-rgb), 0.65);
      color: #ffffff;
    }
    .cg-body { padding: 12px 14px 14px; overflow-y: auto; flex: 1; }
    .cg-panel.minimized .cg-body { display: none; }
    .cg-score-card {
      border-radius: 14px;
      padding: 11px 12px;
      margin-bottom: 10px;
      border: 1px solid rgba(var(--cg-accent-rgb), 0.28);
      background: rgba(255, 255, 255, 0.045);
      box-shadow: inset 0 0 16px rgba(var(--cg-accent-rgb), 0.08);
      transition: border-color 0.35s ease, box-shadow 0.35s ease;
    }
    .cg-score-card.cg-green { border-color: rgba(34, 197, 94, 0.55); background: rgba(34, 197, 94, 0.12); }
    .cg-score-card.cg-yellow { border-color: rgba(234, 179, 8, 0.6); background: rgba(234, 179, 8, 0.12); }
    .cg-score-card.cg-red { border-color: rgba(239, 68, 68, 0.6); background: rgba(239, 68, 68, 0.12); }
    .cg-unassessed-card {
      border-radius: 14px;
      padding: 11px 12px;
      margin-bottom: 10px;
      border: 1px solid rgba(var(--cg-accent-rgb), 0.28);
      background: rgba(255, 255, 255, 0.045);
      color: #f4f4f5;
      font-size: 12px;
      line-height: 1.4;
    }
    .cg-score-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
    .cg-score {
      font-size: 21px;
      font-weight: 800;
      color: var(--cg-accent);
      text-shadow: 0 0 14px rgba(var(--cg-accent-rgb), 0.45);
      transition: color 0.35s ease, text-shadow 0.35s ease;
    }
    .cg-score-bar {
      width: 100%;
      height: 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.09);
      overflow: hidden;
      margin-bottom: 8px;
    }
    .cg-score-bar-fill {
      height: 100%;
      border-radius: 999px;
      background: linear-gradient(90deg, rgba(var(--cg-accent-rgb), 0.65), var(--cg-accent));
      box-shadow: 0 0 10px rgba(var(--cg-accent-rgb), 0.6);
      transition: width 0.45s cubic-bezier(0.22, 1, 0.36, 1), background 0.35s ease;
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
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--cg-accent);
      margin: 11px 0 5px;
      transition: color 0.35s ease;
    }
    .cg-source-note { margin: 4px 0 6px; font-size: 11px; color: #d4d4d8; line-height: 1.35; }
    .cg-obs-note { margin: 3px 0 0; font-size: 10.5px; color: #d4d4d8; line-height: 1.35; }
    .cg-dim {
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 10px;
      margin-bottom: 6px;
      background: rgba(255, 255, 255, 0.035);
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
    .cg-list {
      margin: 0;
      padding: 8px 10px 8px 22px;
      color: #f1f5f9;
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 12px;
      font-size: 12px;
    }
    .cg-list li { margin-bottom: 5px; }
    .cg-list li:last-child { margin-bottom: 0; }
    .cg-rec {
      margin: 0;
      padding: 8px 10px;
      color: #e2e8f0;
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 12px;
      font-size: 12px;
    }
    .cg-refs-toggle {
      margin-top: 10px;
      background: rgba(255, 255, 255, 0.045);
      color: #e2e8f0;
      border: 1px solid rgba(var(--cg-accent-rgb), 0.25);
      border-radius: 10px;
      padding: 6px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      width: 100%;
      text-align: left;
      transition: background 0.2s ease, border-color 0.25s ease;
    }
    .cg-refs-toggle:hover {
      background: rgba(var(--cg-accent-rgb), 0.14);
      border-color: rgba(var(--cg-accent-rgb), 0.55);
    }
    .cg-refs {
      display: none;
      margin-top: 6px;
      padding: 8px 10px;
      background: rgba(0, 0, 0, 0.28);
      border: 1px solid rgba(var(--cg-accent-rgb), 0.2);
      border-radius: 10px;
      font-size: 11px;
      word-break: break-all;
      color: #cbd5e1;
    }
    .cg-refs.open { display: block; }
    .cg-status { color: #cbd5e1; margin: 4px 0; font-size: 11.5px; }
    .cg-disclaimer { margin-top: 8px; padding-top: 6px; border-top: 1px solid rgba(255, 255, 255, 0.08); font-size: 10.5px; color: #94a3b8; }
    .cg-retry {
      margin-top: 8px;
      background: linear-gradient(135deg, var(--cg-accent), rgba(var(--cg-accent-rgb), 0.8));
      color: #090d1c;
      border: none;
      border-radius: 10px;
      padding: 7px 14px;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
      box-shadow: 0 4px 14px rgba(var(--cg-accent-rgb), 0.35);
      transition: transform 0.15s ease, box-shadow 0.25s ease, background 0.35s ease;
    }
    .cg-retry:hover {
      transform: translateY(-1px);
      box-shadow: 0 6px 18px rgba(var(--cg-accent-rgb), 0.5);
    }

    /* Floating AI Robot Assistant */
    .cg-robot-row {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      pointer-events: none;
    }
    .cg-bubble {
      pointer-events: auto;
      max-width: 220px;
      background: rgba(15, 23, 42, 0.94);
      color: #f8fafc;
      border: 1px solid rgba(56, 189, 248, 0.45);
      border-radius: 12px 12px 2px 12px;
      padding: 8px 11px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 11.5px;
      line-height: 1.35;
      box-shadow: 0 8px 22px rgba(0, 0, 0, 0.32);
      cursor: pointer;
      transition: transform 0.18s ease, opacity 0.2s ease, border-color 0.25s ease;
    }
    .cg-bubble:hover { transform: translateY(-2px); }
    .cg-bubble.hidden { display: none; }
    .cg-bubble-score {
      display: inline-block;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #38bdf8;
      margin-bottom: 2px;
    }
    .cg-bubble[data-emotion="happy"] { border-color: rgba(0, 245, 255, 0.5); }
    .cg-bubble[data-emotion="happy"] .cg-bubble-score { color: #00f5ff; }
    .cg-bubble[data-emotion="relaxed"] { border-color: rgba(34, 211, 238, 0.5); }
    .cg-bubble[data-emotion="relaxed"] .cg-bubble-score { color: #22d3ee; }
    .cg-bubble[data-emotion="curious"] { border-color: rgba(56, 189, 248, 0.55); }
    .cg-bubble[data-emotion="curious"] .cg-bubble-score { color: #38bdf8; }
    .cg-bubble[data-emotion="confused"] { border-color: rgba(167, 139, 250, 0.55); }
    .cg-bubble[data-emotion="confused"] .cg-bubble-score { color: #a78bfa; }
    .cg-bubble[data-emotion="worried"] { border-color: rgba(250, 204, 21, 0.65); }
    .cg-bubble[data-emotion="worried"] .cg-bubble-score { color: #facc15; }
    .cg-bubble[data-emotion="shocked"] { border-color: rgba(251, 146, 60, 0.75); }
    .cg-bubble[data-emotion="shocked"] .cg-bubble-score { color: #fb923c; }
    .cg-bubble[data-emotion="critical"] { border-color: rgba(255, 77, 109, 0.9); }
    .cg-bubble[data-emotion="critical"] .cg-bubble-score { color: #ff4d6d; }
    .cg-robot-wrap {
      position: relative;
      pointer-events: none;
      display: inline-flex;
      align-items: flex-end;
      justify-content: center;
    }
    .cg-robot-btn {
      pointer-events: auto;
      touch-action: none;
      background: transparent;
      border: none;
      padding: 0;
      width: 78px;
      height: 82px;
      cursor: grab;
      position: relative;
      filter: drop-shadow(0 8px 14px rgba(15, 23, 42, 0.38));
      transition: transform 0.2s ease;
    }
    .cg-robot-btn.dragging {
      cursor: grabbing;
      transition: none;
    }
    .cg-dock.cg-bot-dragging .cg-bubble,
    .cg-dock.cg-bot-dragging .cg-panel,
    .cg-dock.cg-bot-dragging .cg-bot-close {
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.12s ease;
    }
    .cg-bot-close {
      position: absolute;
      top: -4px;
      left: -2px;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.35);
      background: rgba(15, 23, 42, 0.92);
      color: #f8fafc;
      font-size: 13px;
      font-weight: 700;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      cursor: pointer;
      pointer-events: auto;
      z-index: 3;
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.38);
      transition: transform 0.18s ease, background 0.18s ease, border-color 0.18s ease, color 0.18s ease;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .cg-bot-close:hover {
      background: #fb7185;
      border-color: #fda4af;
      color: #ffffff;
      transform: scale(1.14);
    }
    .cg-bot-close:active { transform: scale(0.95); }
    .cg-bot-close:focus-visible { outline: 2px solid #00f5ff; outline-offset: 2px; }
    .cg-dock.cg-bot-closing .cg-bubble,
    .cg-dock.cg-bot-closing .cg-panel {
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.18s ease;
    }
    .cg-dock.cg-bot-closing .cg-bot-close {
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.12s ease;
    }
    .cg-dock.cg-bot-closing .cg-robot-btn {
      pointer-events: none;
      transform-origin: 50% 72%;
      animation: cg-bot-fall 0.95s cubic-bezier(0.36, 0, 0.66, -0.1) forwards;
    }
    .cg-robot-btn:hover { transform: scale(1.08); }
    .cg-robot-btn:focus-visible {
      outline: 2px solid #00f5ff;
      outline-offset: 4px;
      border-radius: 50%;
    }
    .cg-robot-svg { width: 100%; height: 100%; display: block; overflow: visible; }
    .cg-robot-float { animation: cg-float 3.2s ease-in-out infinite; transform-origin: 50px 55px; }
    .cg-robot-head { animation: cg-head-tilt 4.8s ease-in-out infinite; transform-origin: 50px 66px; }
    .cg-robot-eyes { animation: cg-blink 4.6s ease-in-out infinite; transform-origin: 50px 45px; }
    .cg-robot-arm-left { animation: cg-wave 2.6s ease-in-out infinite; transform-origin: 35px 72px; }
    .cg-robot-btn.reacting .cg-robot-float {
      animation: cg-react-bounce 0.55s cubic-bezier(0.34, 1.56, 0.64, 1), cg-float 3.2s ease-in-out 0.55s infinite;
    }
    .cg-robot-btn[data-emotion="critical"] .cg-robot-float {
      animation: cg-critical-shake 0.7s ease-in-out infinite;
    }
    .cg-robot-pill {
      position: absolute;
      top: -2px;
      right: 2px;
      background: #0f172a;
      color: #00f5ff;
      border: 1px solid #00f5ff;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 800;
      padding: 1px 5px;
      line-height: 1.3;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    @keyframes cg-float {
      0%, 100% { transform: translateY(0px); }
      50% { transform: translateY(-5px); }
    }
    @keyframes cg-head-tilt {
      0%, 100% { transform: rotate(0deg); }
      25% { transform: rotate(-3.5deg); }
      75% { transform: rotate(3.5deg); }
    }
    @keyframes cg-blink {
      0%, 44%, 48%, 94%, 100% { transform: scaleY(1); }
      46% { transform: scaleY(0.12); }
    }
    @keyframes cg-wave {
      0%, 100% { transform: rotate(0deg); }
      50% { transform: rotate(10deg); }
    }
    @keyframes cg-react-bounce {
      0% { transform: scale(1) translateY(0); }
      35% { transform: scale(1.14) translateY(-10px); }
      70% { transform: scale(0.96) translateY(-2px); }
      100% { transform: scale(1) translateY(0); }
    }
    @keyframes cg-critical-shake {
      0%, 100% { transform: translate(0, 0) rotate(0deg); }
      20% { transform: translate(-2px, -3px) rotate(-2deg); }
      40% { transform: translate(2px, -2px) rotate(2deg); }
      60% { transform: translate(-2px, -4px) rotate(-1.5deg); }
      80% { transform: translate(2px, -1px) rotate(1.5deg); }
    }
    @keyframes cg-bot-fall {
      0%   { transform: translate(0, 0) rotate(0deg); opacity: 1; }
      10%  { transform: translate(-4px, -6px) rotate(-14deg); opacity: 1; }
      18%  { transform: translate(4px, -3px) rotate(12deg); opacity: 1; }
      26%  { transform: translate(-2px, -5px) rotate(-8deg); opacity: 1; }
      36%  { transform: translate(2px, 12px) rotate(14deg); opacity: 1; }
      72%  { transform: translate(18px, 55vh) rotate(34deg); opacity: 0.92; }
      100% { transform: translate(28px, calc(100vh + 120px)) rotate(52deg); opacity: 0; }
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
      {
        className: "cg-panel",
        id: "cg-panel",
        "data-emotion": "curious",
        role: "region",
        "aria-label": "ConsentGuard AI Summary"
      },
      h(
        "div",
        { className: "cg-header" },
        h(
          "div",
          { className: "cg-title-wrap" },
          h("span", { className: "cg-title-dot", "aria-hidden": "true" }),
          h("span", { className: "cg-title", textContent: "ConsentGuard AI" })
        ),
        h("div", { className: "cg-controls" }, minBtn, closeBtn)
      ),
      bodyEl
    );

    const bubbleScore = h("div", { className: "cg-bubble-score", id: "cg-bubble-score", textContent: "Checking..." });
    const bubbleText = h("div", { id: "cg-bubble-text", textContent: "Hi! Scanning this page's privacy policy..." });
    const bubble = h(
      "div",
      { className: "cg-bubble", id: "cg-bubble", "data-emotion": "curious", role: "status", "aria-live": "polite" },
      bubbleScore,
      bubbleText
    );
    const robotPill = h("span", { className: "cg-robot-pill", id: "cg-robot-pill", textContent: "..." });
    const robotAvatar = h("span", { id: "cg-robot-avatar" }, buildRobotSvgNode("curious"));
    const botCloseBtn = h("button", {
      className: "cg-bot-close",
      id: "cg-bot-close-btn",
      type: "button",
      title: "Dismiss assistant",
      "aria-label": "Close ConsentGuard AI Assistant",
      textContent: "×"
    });
    const robotBtn = h(
      "button",
      {
        className: "cg-robot-btn",
        id: "cg-robot-btn",
        type: "button",
        "data-emotion": "curious",
        title: "Toggle or drag ConsentGuard AI Assistant",
        "aria-label": "Toggle ConsentGuard AI Assistant"
      },
      robotPill,
      robotAvatar
    );
    const robotWrap = h("div", { className: "cg-robot-wrap" }, botCloseBtn, robotBtn);
    const robotRow = h("div", { className: "cg-robot-row" }, bubble, robotWrap);
    const dock = h("div", { className: "cg-dock" }, panel, robotRow);

    shadow.appendChild(dock);
    (document.body || document.documentElement).appendChild(host);

    let lastRiskScore = null;
    let lastEmotion = "curious";
    let isClosingBot = false;

    // --- Draggable bot logic (independent of click & close) ---
    let dragPointerId = null;
    let dragStartX = 0;
    let dragStartY = 0;
    let hostStartLeft = 0;
    let hostStartTop = 0;
    let hasMovedDuringDrag = false;
    let suppressNextRobotClick = false;
    let hasCustomPosition = false;
    const DRAG_THRESHOLD_PX = 4;

    function clampHostToViewport(left, top) {
      const rect = host.getBoundingClientRect();
      const maxLeft = Math.max(0, window.innerWidth - rect.width);
      const maxTop = Math.max(0, window.innerHeight - rect.height);
      return {
        left: Math.min(Math.max(0, left), maxLeft),
        top: Math.min(Math.max(0, top), maxTop)
      };
    }

    function onRobotPointerDown(e) {
      if (isClosingBot || e.button !== 0) return;
      const rect = host.getBoundingClientRect();
      dragPointerId = e.pointerId;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      hostStartLeft = rect.left;
      hostStartTop = rect.top;
      hasMovedDuringDrag = false;
      try {
        robotBtn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
    }

    function onRobotPointerMove(e) {
      if (dragPointerId === null || e.pointerId !== dragPointerId || isClosingBot) return;
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (!hasMovedDuringDrag && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
        return;
      }
      if (!hasMovedDuringDrag) {
        hasMovedDuringDrag = true;
        hasCustomPosition = true;
        host.style.right = "auto";
        host.style.bottom = "auto";
        robotBtn.classList.add("dragging");
        dock.classList.add("cg-bot-dragging");
        clearEl(robotAvatar);
        robotAvatar.appendChild(buildRobotSvgNode("dragging"));
      }
      const next = clampHostToViewport(hostStartLeft + dx, hostStartTop + dy);
      host.style.left = `${next.left}px`;
      host.style.top = `${next.top}px`;
    }

    function onRobotPointerUp(e) {
      if (dragPointerId === null || e.pointerId !== dragPointerId) return;
      try {
        robotBtn.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture was already released
      }
      robotBtn.classList.remove("dragging");
      dock.classList.remove("cg-bot-dragging");
      if (hasMovedDuringDrag) {
        clearEl(robotAvatar);
        robotAvatar.appendChild(buildRobotSvgNode(lastEmotion));
        suppressNextRobotClick = true;
        setTimeout(() => {
          suppressNextRobotClick = false;
        }, 50);
      }
      dragPointerId = null;
      hasMovedDuringDrag = false;
    }

    function onWindowResize() {
      if (!hasCustomPosition || isClosingBot || !host.isConnected) return;
      const rect = host.getBoundingClientRect();
      const next = clampHostToViewport(rect.left, rect.top);
      host.style.left = `${next.left}px`;
      host.style.top = `${next.top}px`;
    }

    robotBtn.addEventListener("pointerdown", onRobotPointerDown);
    robotBtn.addEventListener("pointermove", onRobotPointerMove);
    robotBtn.addEventListener("pointerup", onRobotPointerUp);
    robotBtn.addEventListener("pointercancel", onRobotPointerUp);
    window.addEventListener("resize", onWindowResize);

    // --- Cute close button with wobble-and-fall animation ---
    function dismissBotWithFall() {
      if (isClosingBot) return;
      isClosingBot = true;
      dock.classList.add("cg-bot-closing");

      let removed = false;
      let fallbackTimer = null;

      const finishRemoval = () => {
        if (removed) return;
        removed = true;
        if (fallbackTimer !== null) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        robotBtn.removeEventListener("animationend", onFallEnd);
        window.removeEventListener("resize", onWindowResize);
        panelController = null;
        if (host.isConnected) {
          host.remove();
        }
      };

      const onFallEnd = (e) => {
        if (e.target !== robotBtn || e.animationName !== "cg-bot-fall") return;
        finishRemoval();
      };

      robotBtn.addEventListener("animationend", onFallEnd);
      fallbackTimer = setTimeout(finishRemoval, 1100);
    }

    botCloseBtn.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
    });
    botCloseBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dismissBotWithFall();
    });

    function updateRobotState(score, emotion, labelText, messageText) {
      lastEmotion = emotion;
      panel.setAttribute("data-emotion", emotion);
      robotBtn.setAttribute("data-emotion", emotion);
      bubble.setAttribute("data-emotion", emotion);
      if (!hasMovedDuringDrag) {
        clearEl(robotAvatar);
        robotAvatar.appendChild(buildRobotSvgNode(emotion));
      }
      robotPill.textContent = typeof score === "number" ? `${score}%` : "!";
      bubbleScore.textContent = labelText;
      bubbleText.textContent = messageText;

      if (typeof score === "number" && score !== lastRiskScore) {
        robotBtn.classList.remove("reacting");
        void robotBtn.offsetWidth;
        robotBtn.classList.add("reacting");
        lastRiskScore = score;
      }
    }

    function togglePanel(forceOpen) {
      if (isClosingBot) return;
      const nextOpen =
        typeof forceOpen === "boolean" ? forceOpen : !panel.classList.contains("open");
      panel.classList.toggle("open", nextOpen);
      if (nextOpen) {
        panel.classList.remove("minimized");
        minBtn.textContent = "_";
        minBtn.title = "Minimize";
        bubble.classList.add("hidden");
      } else {
        bubble.classList.remove("hidden");
      }
      if (hasCustomPosition && host.isConnected) {
        const rect = host.getBoundingClientRect();
        const next = clampHostToViewport(rect.left, rect.top);
        host.style.left = `${next.left}px`;
        host.style.top = `${next.top}px`;
      }
    }

    panelController = { toggle: togglePanel };

    robotBtn.addEventListener("click", () => {
      if (suppressNextRobotClick || isClosingBot) {
        suppressNextRobotClick = false;
        return;
      }
      togglePanel();
    });
    bubble.addEventListener("click", () => togglePanel(true));

    minBtn.addEventListener("click", () => {
      const isMin = panel.classList.toggle("minimized");
      minBtn.textContent = isMin ? "+" : "_";
      minBtn.title = isMin ? "Expand" : "Minimize";
    });
    closeBtn.addEventListener("click", () => togglePanel(false));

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

      const detectedDims = dimensions
        .filter((d) => d.status === "detected")
        .slice()
        .sort((a, b) => Number(Boolean(b.has_conflict)) - Number(Boolean(a.has_conflict)) || (b.weight || 0) - (a.weight || 0));
      const topDims = detectedDims.slice(0, 3);

      // Update risk-reactive AI robot assistant without misrepresenting unassessed data as safe
      if (visual.isUnassessed) {
        updateRobotState(
          null,
          "confused",
          hasExtractionFailure ? "Policy Error" : "Check Needed",
          getRobotBubbleMessage(
            null,
            "confused",
            null,
            hasExtractionFailure
              ? "Couldn't retrieve the privacy policy. Click me for details!"
              : "Not enough policy details to assess safety yet. Click me!"
          )
        );
      } else {
        const realRiskScore =
          typeof scoreObj.risk_score === "number" ? scoreObj.risk_score : null;
        const robotEmotion = getRobotEmotion(realRiskScore);
        const emotionLabels = {
          happy: "Happy · Low Risk",
          relaxed: "Relaxed · Mild Risk",
          curious: "Curious · Moderate",
          confused: "Confused",
          worried: "Worried · Elevated",
          shocked: "Shocked · High Risk",
          critical: "High Risk Alert!"
        };
        updateRobotState(
          realRiskScore,
          robotEmotion,
          emotionLabels[robotEmotion] || (scoreObj.scorecard_level || "Checked"),
          getRobotBubbleMessage(realRiskScore, robotEmotion, topDims[0]?.label)
        );
      }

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
        const clampedScore = Math.max(0, Math.min(100, Number(scoreObj.risk_score ?? 0)));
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
              { className: "cg-score-bar", "aria-hidden": "true" },
              h("div", { className: "cg-score-bar-fill", style: `width:${clampedScore}%` })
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
      updateRobotState(null, "curious", "Scanning...", "Hi! Checking this page's privacy policy...");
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
        updateRobotState(
          null,
          "confused",
          "Offline",
          "Hmm, I couldn't reach the analyzer yet. Click me to retry!"
        );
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
      if (panelController) {
        panelController.toggle();
      } else {
        openFloatingPanel();
        if (panelController) panelController.toggle(true);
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
