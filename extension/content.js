/* ConsentGuard AI content script - extracts consent & privacy signals from the active page */

(() => {
  if (typeof window.__consentGuardCleanup === "function") {
    try {
      window.__consentGuardCleanup();
    } catch {
      // Ignore cleanup errors from previous invalidated instance
    }
  }

  const PANEL_HOST_ID_REF = "consentguard-floating-panel-host";
  const activeTimers = new Set();
  let resizeListener = null;
  let messageListener = null;
  let domReadyListener = null;

  function isExtensionContextValid() {
    try {
      return Boolean(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function safeSetTimeout(fn, delayMs) {
    const id = setTimeout(() => {
      activeTimers.delete(id);
      fn();
    }, delayMs);
    activeTimers.add(id);
    return id;
  }

  function cleanupConsentGuard() {
    activeTimers.forEach((id) => clearTimeout(id));
    activeTimers.clear();

    if (resizeListener) {
      window.removeEventListener("resize", resizeListener);
      resizeListener = null;
    }
    if (domReadyListener) {
      document.removeEventListener("DOMContentLoaded", domReadyListener);
      domReadyListener = null;
    }
    if (messageListener && isExtensionContextValid()) {
      try {
        chrome.runtime.onMessage.removeListener(messageListener);
      } catch {
        // Ignore if runtime is already torn down
      }
    }
    messageListener = null;

    const existingHost = document.getElementById(PANEL_HOST_ID_REF);
    if (existingHost && existingHost.isConnected) {
      existingHost.remove();
    }
  }

  window.__consentGuardCleanup = cleanupConsentGuard;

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

  function getRobotEmotion(score) {
    if (typeof score !== "number" || Number.isNaN(score)) return "confused";
    if (score <= 20) return "happy";
    if (score <= 40) return "relaxed";
    if (score <= 60) return "curious";
    if (score <= 75) return "worried";
    if (score <= 90) return "shocked";
    return "critical";
  }

  function getRobotBubbleMessage(score, emotion, topFinding) {
    if (emotion === "confused") {
      return "Hmm, I couldn't reach the analyzer yet. Click me to retry!";
    }
    const prefix = `${score}% risk`;
    switch (emotion) {
      case "happy":
        return `${prefix} — Looks super safe! ✨`;
      case "relaxed":
        return `${prefix} — Pretty chill privacy policy.`;
      case "curious":
        return topFinding
          ? `${prefix} — Hmm, noticed: ${topFinding}`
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
          : `${prefix} — Critical privacy risk!`;
      default:
        return `${prefix} — Privacy check complete.`;
    }
  }

  function buildRobotSvg(emotion) {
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

    let eyesMarkup = "";
    let mouthMarkup = "";
    let chestIcon = `<path d="M50 86.2c-2.6-2.2-5.2-4.3-5.2-6.8 0-1.9 1.5-3.2 3.2-3.2 1.1 0 1.7.6 2 1.3.3-.7.9-1.3 2-1.3 1.7 0 3.2 1.3 3.2 3.2 0 2.5-2.6 4.6-5.2 6.8z" fill="url(#cg-scan-fill)" />`;

    switch (emotion) {
      case "happy":
        eyesMarkup = `
          <rect x="37" y="39" width="9" height="13" rx="4.5" fill="url(#cg-scan-fill)"/>
          <rect x="54" y="39" width="9" height="13" rx="4.5" fill="url(#cg-scan-fill)"/>`;
        mouthMarkup = `<path d="M46 54.5c1.5 2.4 6.5 2.4 8 0z" fill="url(#cg-scan-fill)"/>`;
        break;
      case "relaxed":
        eyesMarkup = `
          <path d="M36.5 46.5c2-3.2 7-3.2 9 0" stroke="${glow}" stroke-width="3.4" stroke-linecap="round" fill="none"/>
          <path d="M54.5 46.5c2-3.2 7-3.2 9 0" stroke="${glow}" stroke-width="3.4" stroke-linecap="round" fill="none"/>`;
        mouthMarkup = `<path d="M46 54.5c2 2.2 6 2.2 8 0" stroke="${glow}" stroke-width="2.4" stroke-linecap="round" fill="none"/>`;
        break;
      case "curious":
        eyesMarkup = `
          <rect x="37.5" y="40.5" width="8.2" height="10" rx="4.1" fill="url(#cg-scan-fill)"/>
          <rect x="53.5" y="37.5" width="10" height="14" rx="5" fill="url(#cg-scan-fill)"/>`;
        mouthMarkup = `<circle cx="51" cy="55.5" r="2.2" fill="url(#cg-scan-fill)"/>`;
        break;
      case "confused":
        eyesMarkup = `
          <path d="M37 44l8 3" stroke="${glow}" stroke-width="3" stroke-linecap="round"/>
          <circle cx="58.5" cy="45" r="4.8" fill="url(#cg-scan-fill)"/>
          <text x="68" y="33" font-size="9" font-weight="800" fill="${glow}">?</text>`;
        mouthMarkup = `<path d="M45 55.5c1.8-1.5 3.4 1.5 5 0s3.2-1.5 5 0" stroke="${glow}" stroke-width="2.2" stroke-linecap="round" fill="none"/>`;
        break;
      case "worried":
        eyesMarkup = `
          <path d="M36.5 42.5l9-2.2" stroke="${glow}" stroke-width="2.2" stroke-linecap="round"/>
          <path d="M63.5 42.5l-9-2.2" stroke="${glow}" stroke-width="2.2" stroke-linecap="round"/>
          <rect x="38" y="43.5" width="7.5" height="9" rx="3.7" fill="url(#cg-scan-fill)"/>
          <rect x="54.5" y="43.5" width="7.5" height="9" rx="3.7" fill="url(#cg-scan-fill)"/>`;
        mouthMarkup = `<path d="M45.5 56.5c2.2-2.2 6.8-2.2 9 0" stroke="${glow}" stroke-width="2.4" stroke-linecap="round" fill="none"/>`;
        break;
      case "shocked":
        eyesMarkup = `
          <circle cx="41.5" cy="44.5" r="5.6" fill="url(#cg-scan-fill)"/>
          <circle cx="58.5" cy="44.5" r="5.6" fill="url(#cg-scan-fill)"/>
          <circle cx="41.5" cy="44.5" r="2" fill="#090d12"/>
          <circle cx="58.5" cy="44.5" r="2" fill="#090d12"/>`;
        mouthMarkup = `<ellipse cx="50" cy="56" rx="3.4" ry="4.1" fill="url(#cg-scan-fill)"/>`;
        break;
      case "critical":
        eyesMarkup = `
          <path d="M35.5 39.5l10 3.5" stroke="${glow}" stroke-width="2.8" stroke-linecap="round"/>
          <path d="M64.5 39.5l-10 3.5" stroke="${glow}" stroke-width="2.8" stroke-linecap="round"/>
          <rect x="37.5" y="43" width="8.5" height="8" rx="2.5" fill="url(#cg-scan-fill)"/>
          <rect x="54" y="43" width="8.5" height="8" rx="2.5" fill="url(#cg-scan-fill)"/>`;
        mouthMarkup = `<path d="M43 56l2.5-2.5 2.5 2.5 2.5-2.5 2.5 2.5 2.5-2.5" stroke="${glow}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
        chestIcon = `<path d="M50 75.5l1.2 6h-2.4l1.2-6zm0 8.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z" fill="${glow}"/>`;
        break;
      case "dragging":
        eyesMarkup = `
          <path d="M37 41.5l7.5 4.2-7.5 4.2" stroke="${glow}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
          <path d="M63 41.5l-7.5 4.2 7.5 4.2" stroke="${glow}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
        mouthMarkup = `<path d="M44 55.5c2 3.2 4 3.2 6 0s4-3.2 6 0" stroke="${glow}" stroke-width="2.6" stroke-linecap="round" fill="none"/>`;
        break;
    }

    return `
      <svg class="cg-robot-svg" viewBox="0 0 100 106" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <radialGradient id="cg-body-grad" cx="38%" cy="30%" r="68%">
            <stop offset="0%" stop-color="#ffffff"/>
            <stop offset="70%" stop-color="#e9eff5"/>
            <stop offset="100%" stop-color="#cbd5e1"/>
          </radialGradient>
          <radialGradient id="cg-screen-grad" cx="50%" cy="35%" r="65%">
            <stop offset="0%" stop-color="#1f2937"/>
            <stop offset="60%" stop-color="#0b0f14"/>
            <stop offset="100%" stop-color="#030508"/>
          </radialGradient>
          <pattern id="cg-scanlines" width="4" height="2.4" patternUnits="userSpaceOnUse">
            <rect width="4" height="1.6" fill="${glow}"/>
            <rect y="1.6" width="4" height="0.8" fill="${glow}" fill-opacity="0.32"/>
          </pattern>
          <linearGradient id="cg-scan-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${glow}"/>
            <stop offset="100%" stop-color="${glow}" stop-opacity="0.82"/>
          </linearGradient>
          <filter id="cg-cyan-glow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="1.8" result="blur"/>
            <feMerge>
              <feMergeNode in="blur"/>
              <feMergeNode in="SourceGraphic"/>
            </feMerge>
          </filter>
        </defs>

        <g class="cg-robot-float">
          <!-- Left floating arm (waving) -->
          <path class="cg-robot-arm-left" d="M36 73C26 70 15 65 9 63c-2.5-.8-2.8-2.6-.2-2.7 9-.3 21 3 29 9.5 1.5 1.2.4 3.9-1.8 3.2z" fill="url(#cg-body-grad)"/>
          <!-- Right floating arm -->
          <path class="cg-robot-arm-right" d="M64 73c10-2 20 8 24 18 .9 2.2-.8 3.3-2.5 1.8-7.5-6.6-15-12-21-15.5-1.6-1-2.1-3.9-.5-4.3z" fill="url(#cg-body-grad)"/>

          <!-- Rounded white body -->
          <ellipse cx="50" cy="83" rx="14.5" ry="16" fill="url(#cg-body-grad)"/>
          <!-- Chest black screen -->
          <circle cx="50" cy="80.5" r="8.2" fill="url(#cg-screen-grad)" stroke="#334155" stroke-width="0.6"/>
          <g filter="url(#cg-cyan-glow)">
            ${chestIcon}
          </g>

          <!-- Head & Antenna group -->
          <g class="cg-robot-head">
            <!-- Antenna -->
            <line x1="50" y1="18" x2="50" y2="9.5" stroke="#e2e8f0" stroke-width="2.2" stroke-linecap="round"/>
            <circle class="cg-antenna-tip" cx="50" cy="7.5" r="4" fill="url(#cg-body-grad)" stroke="${emotion === "critical" ? "#ff4d6d" : "#dbeafe"}" stroke-width="${emotion === "critical" ? "1.6" : "0.6"}"/>
            <!-- Rounded white head -->
            <ellipse cx="50" cy="44" rx="28" ry="25.5" fill="url(#cg-body-grad)"/>
            <!-- Glossy black facial screen -->
            <ellipse cx="50" cy="45.5" rx="21.5" ry="18.2" fill="url(#cg-screen-grad)" stroke="#334155" stroke-width="0.8"/>
            <!-- Specular screen glass highlight -->
            <path d="M35 37c4-6 11-9 19-8.5-7 1-13 4.5-19 8.5z" fill="#ffffff" fill-opacity="0.16"/>
            <!-- Expressive eyes (with blink group) -->
            <g class="cg-robot-eyes" filter="url(#cg-cyan-glow)">
              ${eyesMarkup}
            </g>
            <!-- Expressive mouth -->
            <g filter="url(#cg-cyan-glow)">
              ${mouthMarkup}
            </g>
          </g>
        </g>
      </svg>
    `;
  }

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
          --cg-accent: #38bdf8;
          --cg-accent-rgb: 56, 189, 248;
          pointer-events: auto;
          width: 320px;
          max-width: calc(100vw - 32px);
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
          font-size: 12px;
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
        .cg-panel.minimized {
          width: auto;
        }
        .cg-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 12px 14px;
          border-bottom: 1px solid rgba(var(--cg-accent-rgb), 0.2);
          background: linear-gradient(90deg, rgba(var(--cg-accent-rgb), 0.12), rgba(255, 255, 255, 0.02));
          transition: border-color 0.35s ease, background 0.35s ease;
        }
        .cg-panel.minimized .cg-header {
          border-bottom: none;
        }
        .cg-title-wrap {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .cg-title-dot {
          width: 9px;
          height: 9px;
          border-radius: 50%;
          background: var(--cg-accent);
          box-shadow: 0 0 10px var(--cg-accent);
          transition: background 0.35s ease, box-shadow 0.35s ease;
          flex-shrink: 0;
        }
        .cg-title {
          font-weight: 700;
          font-size: 13px;
          letter-spacing: 0.02em;
          color: #f8fafc;
        }
        .cg-controls {
          display: flex;
          gap: 6px;
        }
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
        .cg-body {
          padding: 14px;
        }
        .cg-panel.minimized .cg-body {
          display: none;
        }
        .cg-score-card {
          padding: 10px 12px;
          border-radius: 14px;
          background: rgba(255, 255, 255, 0.045);
          border: 1px solid rgba(var(--cg-accent-rgb), 0.28);
          box-shadow: inset 0 0 16px rgba(var(--cg-accent-rgb), 0.08);
          margin-bottom: 12px;
          transition: border-color 0.35s ease, box-shadow 0.35s ease;
        }
        .cg-score-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 8px;
        }
        .cg-score {
          font-size: 21px;
          font-weight: 800;
          color: var(--cg-accent);
          text-shadow: 0 0 14px rgba(var(--cg-accent-rgb), 0.45);
          transition: color 0.35s ease, text-shadow 0.35s ease;
        }
        .cg-level {
          font-size: 10.5px;
          font-weight: 600;
          color: var(--cg-accent);
          background: rgba(var(--cg-accent-rgb), 0.14);
          border: 1px solid rgba(var(--cg-accent-rgb), 0.35);
          padding: 3px 8px;
          border-radius: 999px;
          text-align: right;
          transition: color 0.35s ease, background 0.35s ease, border-color 0.35s ease;
        }
        .cg-score-bar {
          width: 100%;
          height: 6px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.09);
          overflow: hidden;
        }
        .cg-score-bar-fill {
          height: 100%;
          border-radius: 999px;
          background: linear-gradient(90deg, rgba(var(--cg-accent-rgb), 0.65), var(--cg-accent));
          box-shadow: 0 0 10px rgba(var(--cg-accent-rgb), 0.6);
          transition: width 0.45s cubic-bezier(0.22, 1, 0.36, 1), background 0.35s ease;
        }
        .cg-label {
          font-size: 10px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: var(--cg-accent);
          margin: 10px 0 5px;
          transition: color 0.35s ease;
        }
        .cg-list {
          margin: 0;
          padding: 8px 10px 8px 22px;
          color: #f1f5f9;
          background: rgba(255, 255, 255, 0.035);
          border: 1px solid rgba(255, 255, 255, 0.08);
          border-radius: 12px;
        }
        .cg-list li {
          margin-bottom: 4px;
        }
        .cg-list li:last-child {
          margin-bottom: 0;
        }
        .cg-rec {
          margin: 0;
          padding: 8px 10px;
          color: #e2e8f0;
          background: rgba(255, 255, 255, 0.035);
          border: 1px solid rgba(255, 255, 255, 0.08);
          border-radius: 12px;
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
        .cg-refs.open {
          display: block;
        }
        .cg-status {
          color: #cbd5e1;
          margin: 4px 0;
          font-size: 11.5px;
        }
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
        .cg-dock {
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 8px;
          pointer-events: none;
        }
        .cg-panel {
          display: none;
          pointer-events: auto;
        }
        .cg-panel.open {
          display: block;
          animation: cg-panel-in 0.22s ease-out;
        }
        @keyframes cg-panel-in {
          from { opacity: 0; transform: translateY(8px) scale(0.97); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        .cg-robot-row {
          display: flex;
          align-items: flex-end;
          gap: 8px;
          pointer-events: none;
        }
        .cg-bubble {
          pointer-events: auto;
          max-width: 215px;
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
        .cg-bubble:hover {
          transform: translateY(-2px);
        }
        .cg-bubble.hidden {
          display: none;
        }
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

        .cg-robot-btn {
          pointer-events: auto;
          background: transparent;
          border: none;
          padding: 0;
          width: 78px;
          height: 82px;
          cursor: pointer;
          position: relative;
          filter: drop-shadow(0 8px 14px rgba(15, 23, 42, 0.38));
          transition: transform 0.2s ease;
        }
        .cg-robot-btn:hover {
          transform: scale(1.08);
        }
        .cg-robot-btn:focus-visible {
          outline: 2px solid #00f5ff;
          outline-offset: 4px;
          border-radius: 50%;
        }
        .cg-robot-svg {
          width: 100%;
          height: 100%;
          display: block;
          overflow: visible;
        }
        .cg-robot-float {
          animation: cg-float 3.2s ease-in-out infinite;
          transform-origin: 50px 55px;
        }
        .cg-robot-head {
          animation: cg-head-tilt 4.8s ease-in-out infinite;
          transform-origin: 50px 66px;
        }
        .cg-robot-eyes {
          animation: cg-blink 4.6s ease-in-out infinite;
          transform-origin: 50px 45px;
        }
        .cg-robot-arm-left {
          animation: cg-wave 2.6s ease-in-out infinite;
          transform-origin: 35px 72px;
        }
        .cg-robot-btn.reacting .cg-robot-float {
          animation: cg-react-bounce 0.55s cubic-bezier(0.34, 1.56, 0.64, 1), cg-float 3.2s ease-in-out 0.55s infinite;
        }
        .cg-robot-btn[data-emotion="critical"] .cg-robot-float {
          animation: cg-critical-shake 0.7s ease-in-out infinite;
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
        .cg-risk-pill {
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
        .cg-robot-wrap {
          position: relative;
          pointer-events: none;
          display: inline-flex;
          align-items: flex-end;
          justify-content: center;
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
        .cg-bot-close:active {
          transform: scale(0.95);
        }
        .cg-bot-close:focus-visible {
          outline: 2px solid #00f5ff;
          outline-offset: 2px;
        }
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
        @keyframes cg-bot-fall {
          0%   { transform: translate(0, 0) rotate(0deg); opacity: 1; }
          10%  { transform: translate(-4px, -6px) rotate(-14deg); opacity: 1; }
          18%  { transform: translate(4px, -3px) rotate(12deg); opacity: 1; }
          26%  { transform: translate(-2px, -5px) rotate(-8deg); opacity: 1; }
          36%  { transform: translate(2px, 12px) rotate(14deg); opacity: 1; }
          72%  { transform: translate(18px, 55vh) rotate(34deg); opacity: 0.92; }
          100% { transform: translate(28px, calc(100vh + 120px)) rotate(52deg); opacity: 0; }
        }
      </style>
      <div class="cg-dock">
        <div class="cg-panel" id="cg-panel" data-emotion="curious" role="region" aria-label="ConsentGuard AI Summary">
          <div class="cg-header">
            <div class="cg-title-wrap">
              <span class="cg-title-dot" aria-hidden="true"></span>
              <span class="cg-title">ConsentGuard AI</span>
            </div>
            <div class="cg-controls">
              <button class="cg-icon-btn" id="cg-min-btn" title="Minimize" aria-label="Minimize panel">_</button>
              <button class="cg-icon-btn" id="cg-close-btn" title="Close" aria-label="Close panel">&times;</button>
            </div>
          </div>
          <div class="cg-body" id="cg-body">
            <div class="cg-status">Analyzing privacy &amp; consent risks...</div>
          </div>
        </div>
        <div class="cg-robot-row">
          <div class="cg-bubble" id="cg-bubble" data-emotion="curious" role="status" aria-live="polite">
            <div class="cg-bubble-score" id="cg-bubble-score">Checking...</div>
            <div id="cg-bubble-text">Hi! Scanning this page's privacy policy...</div>
          </div>
          <div class="cg-robot-wrap">
            <button class="cg-bot-close" id="cg-bot-close-btn" type="button" title="Dismiss assistant" aria-label="Close ConsentGuard AI Assistant">&times;</button>
            <button class="cg-robot-btn" id="cg-robot-btn" data-emotion="curious" title="Toggle ConsentGuard AI Assistant" aria-label="Toggle ConsentGuard AI Assistant">
              <span class="cg-risk-pill" id="cg-risk-pill">...</span>
              <span id="cg-robot-avatar">${buildRobotSvg("curious")}</span>
            </button>
          </div>
        </div>
      </div>
    `;

    (document.body || document.documentElement).appendChild(host);

    const dock = shadow.querySelector(".cg-dock");
    const panel = shadow.getElementById("cg-panel");
    const bodyEl = shadow.getElementById("cg-body");
    const minBtn = shadow.getElementById("cg-min-btn");
    const closeBtn = shadow.getElementById("cg-close-btn");
    const botCloseBtn = shadow.getElementById("cg-bot-close-btn");
    const robotBtn = shadow.getElementById("cg-robot-btn");
    const robotAvatar = shadow.getElementById("cg-robot-avatar");
    const riskPill = shadow.getElementById("cg-risk-pill");
    const bubble = shadow.getElementById("cg-bubble");
    const bubbleScore = shadow.getElementById("cg-bubble-score");
    const bubbleText = shadow.getElementById("cg-bubble-text");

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
        robotAvatar.innerHTML = buildRobotSvg("dragging");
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
        robotAvatar.innerHTML = buildRobotSvg(lastEmotion);
        suppressNextRobotClick = true;
        safeSetTimeout(() => {
          suppressNextRobotClick = false;
        }, 50);
      }
      dragPointerId = null;
      hasMovedDuringDrag = false;
    }

    robotBtn.addEventListener("pointerdown", onRobotPointerDown);
    robotBtn.addEventListener("pointermove", onRobotPointerMove);
    robotBtn.addEventListener("pointerup", onRobotPointerUp);
    robotBtn.addEventListener("pointercancel", onRobotPointerUp);

    resizeListener = () => {
      if (!hasCustomPosition || isClosingBot || !host.isConnected) return;
      const rect = host.getBoundingClientRect();
      const next = clampHostToViewport(rect.left, rect.top);
      host.style.left = `${next.left}px`;
      host.style.top = `${next.top}px`;
    };
    window.addEventListener("resize", resizeListener);

    // --- Cute close button with wobble-and-fall animation ---
    function dismissBotWithFall() {
      if (isClosingBot) return;
      isClosingBot = true;
      dock.classList.add("cg-bot-closing");

      const finishRemoval = () => {
        if (host.isConnected) {
          host.remove();
        }
        if (!isExtensionContextValid()) {
          cleanupConsentGuard();
        }
      };

      robotBtn.addEventListener("animationend", finishRemoval, { once: true });
      safeSetTimeout(finishRemoval, 1100);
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
        robotAvatar.innerHTML = buildRobotSvg(emotion);
      }
      riskPill.textContent = typeof score === "number" ? `${score}%` : "!";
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
    }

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

    closeBtn.addEventListener("click", () => {
      togglePanel(false);
    });

    function renderLoading() {
      bodyEl.innerHTML = `<div class="cg-status">Analyzing privacy &amp; consent risks...</div>`;
      updateRobotState(null, "curious", "Scanning...", "Hi! Checking this page's privacy policy...");
    }

    function renderError(message) {
      bodyEl.innerHTML = `
        <div class="cg-status">${escapeHtml(message)}</div>
        <button class="cg-retry" id="cg-retry-btn">Retry</button>
      `;
      updateRobotState(
        null,
        "confused",
        "Offline",
        getRobotBubbleMessage(null, "confused", null)
      );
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
      const realRiskScore =
        typeof scoreObj.risk_score === "number" ? scoreObj.risk_score : null;
      const policyFindings = data.policy_statements?.policy_findings || [];
      const topFindings = policyFindings.slice(0, 3);
      const robotEmotion = getRobotEmotion(realRiskScore);
      const emotionLabels = {
        happy: "Happy · Low Risk",
        relaxed: "Relaxed · Mild Risk",
        curious: "Curious · Moderate",
        confused: "Confused",
        worried: "Worried · Elevated",
        shocked: "Shocked · High Risk",
        critical: "Critical Alert!"
      };
      updateRobotState(
        realRiskScore,
        robotEmotion,
        emotionLabels[robotEmotion] || (scoreObj.risk_level || "Checked"),
        getRobotBubbleMessage(realRiskScore, robotEmotion, topFindings[0]?.title)
      );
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

      const clampedScore = Math.max(0, Math.min(100, Number(scoreObj.risk_score ?? 0)));
      bodyEl.innerHTML = `
        <div class="cg-score-card">
          <div class="cg-score-row">
            <span class="cg-score">${escapeHtml(scoreObj.risk_score ?? 0)} / 100</span>
            <span class="cg-level">${escapeHtml(scoreObj.risk_level || "Low")} (${escapeHtml(
              scoreObj.score_label || "Prototype Estimate"
            )})</span>
          </div>
          <div class="cg-score-bar" aria-hidden="true">
            <div class="cg-score-bar-fill" style="width:${clampedScore}%"></div>
          </div>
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
      if (!isExtensionContextValid()) {
        renderError("Extension was reloaded. Refresh this webpage to reconnect ConsentGuard AI.");
        return;
      }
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
      try {
        chrome.runtime.sendMessage(
          { type: "RUN_AGENT_WORKFLOW", payload: agentPayload },
          (response) => {
            if (!isExtensionContextValid()) {
              renderError("Extension was reloaded. Refresh this webpage to reconnect ConsentGuard AI.");
              return;
            }
            if (chrome.runtime.lastError) {
              const msg = chrome.runtime.lastError.message || "Runtime error";
              if (/Extension context invalidated/i.test(msg)) {
                renderError("Extension was reloaded. Refresh this webpage to reconnect ConsentGuard AI.");
              } else {
                renderError("Extension error: " + msg);
              }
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
      } catch (err) {
        const msg = err?.message || String(err);
        if (/Extension context invalidated/i.test(msg)) {
          renderError("Extension was reloaded. Refresh this webpage to reconnect ConsentGuard AI.");
        } else {
          renderError("Extension error: " + msg);
        }
      }
    }

    runPanelAnalysis();
    return togglePanel;
  }

  let togglePanelFn = null;

  function ensureAndTogglePanel() {
    if (!isExtensionContextValid()) {
      cleanupConsentGuard();
      return;
    }
    if (!document.getElementById(PANEL_HOST_ID)) {
      togglePanelFn = createFloatingPanel();
      if (typeof togglePanelFn === "function") {
        togglePanelFn(true);
      }
    } else if (typeof togglePanelFn === "function") {
      togglePanelFn();
    }
  }

  messageListener = (message, _sender, sendResponse) => {
    if (!isExtensionContextValid() || !message) return false;
    if (message.type === "TOGGLE_PANEL") {
      ensureAndTogglePanel();
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === "SCAN_PAGE") {
      try {
        sendResponse({ ok: true, data: scanPage() });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    }
    return false;
  };

  if (isExtensionContextValid()) {
    chrome.runtime.onMessage.addListener(messageListener);
  }

  function initFloatingPanel() {
    if (!isExtensionContextValid()) return;
    const maybeToggle = createFloatingPanel();
    if (typeof maybeToggle === "function") {
      togglePanelFn = maybeToggle;
    }
  }

  if (document.readyState === "loading") {
    domReadyListener = initFloatingPanel;
    document.addEventListener("DOMContentLoaded", domReadyListener, { once: true });
  } else {
    initFloatingPanel();
  }
})();
