/* ConsentGuard AI background service worker */

const API_BASE = "http://127.0.0.1:8000";

const DEFAULT_BADGE_BG = "#0b1324"; // Dark navy
const BADGE_TEXT_COLOR = "#ffffff"; // White text

const SCORECARD_COLORS = {
  green: "#16a34a",
  yellow: "#ca8a04",
  red: "#dc2626"
};

const LEGACY_LEVEL_COLORS = {
  Low: SCORECARD_COLORS.green,
  Medium: SCORECARD_COLORS.yellow,
  High: SCORECARD_COLORS.red,
  Critical: SCORECARD_COLORS.red
};

function clearActionBadge(tabId) {
  const opts = tabId ? { text: "", tabId } : { text: "" };
  chrome.action.setBadgeText(opts);
}

function setRiskBadge(score, level, tabId, scorecardColor, confidenceLevel) {
  // Never show a grey risk badge or misleading Low Risk badge when unassessed
  if (confidenceLevel === "insufficient_data" || typeof score !== "number" || Number.isNaN(score)) {
    clearActionBadge(tabId);
    return;
  }

  const normalizedLevel = String(level || "");
  const bgColor =
    SCORECARD_COLORS[scorecardColor] ||
    LEGACY_LEVEL_COLORS[normalizedLevel] ||
    DEFAULT_BADGE_BG;

  const textOpts = tabId ? { text: String(score), tabId } : { text: String(score) };
  const bgOpts = tabId ? { color: bgColor, tabId } : { color: bgColor };
  const fgOpts = tabId
    ? { color: BADGE_TEXT_COLOR, tabId }
    : { color: BADGE_TEXT_COLOR };

  chrome.action.setBadgeText(textOpts);
  chrome.action.setBadgeBackgroundColor(bgOpts);
  if (typeof chrome.action.setBadgeTextColor === "function") {
    chrome.action.setBadgeTextColor(fgOpts);
  }
}

async function parseErrorMessage(res) {
  try {
    const errJson = await res.json();
    return errJson?.detail || errJson?.message || `API returned status ${res.status}`;
  } catch {
    return `API returned status ${res.status}`;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  clearActionBadge();
});

chrome.runtime.onStartup.addListener(() => {
  clearActionBadge();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    clearActionBadge(tabId);
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id || !tab.url || !/^https?:/i.test(tab.url)) {
    // On restricted browser pages (e.g. New Tab / chrome://), open the compact popup window
    chrome.windows.create({
      url: chrome.runtime.getURL("popup.html"),
      type: "popup",
      width: 420,
      height: 580
    });
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_PANEL" });
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
      await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_PANEL" });
    } catch {
      chrome.windows.create({
        url: chrome.runtime.getURL("popup.html"),
        type: "popup",
        width: 420,
        height: 580
      });
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;

  if (message.type === "UPDATE_BADGE") {
    setRiskBadge(
      message.risk_score,
      message.risk_level,
      sender?.tab?.id,
      message.scorecard_color,
      message.confidence_level
    );
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "API_REQUEST") {
    const path = String(message.path || "");
    const method = String(message.method || "GET").toUpperCase();
    const fetchOpts = { method, headers: {} };
    if (message.body !== undefined) {
      fetchOpts.headers["Content-Type"] = "application/json";
      fetchOpts.body = JSON.stringify(message.body);
    }

    fetch(`${API_BASE}${path}`, fetchOpts)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(await parseErrorMessage(res));
        }
        const data = await res.json();
        if (message.updateBadge) {
          const ps = data?.privacy_score || data;
          setRiskBadge(
            ps?.risk_score,
            ps?.risk_level,
            sender?.tab?.id,
            ps?.scorecard_color,
            ps?.confidence_level
          );
        }
        sendResponse({ ok: true, data });
      })
      .catch((err) => {
        if (message.updateBadge) {
          clearActionBadge(sender?.tab?.id);
        }
        sendResponse({
          ok: false,
          error: err?.message || `Could not reach ConsentGuard AI backend at ${API_BASE}`
        });
      });
    return true;
  }

  if (message.type === "RUN_AGENT_WORKFLOW") {
    fetch(`${API_BASE}/api/agent/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message.payload)
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(await parseErrorMessage(res));
        }
        return res.json();
      })
      .then((data) => {
        const ps = data?.privacy_score;
        if (ps) {
          setRiskBadge(
            ps.risk_score,
            ps.risk_level,
            sender?.tab?.id,
            ps.scorecard_color,
            ps.confidence_level
          );
        } else {
          clearActionBadge(sender?.tab?.id);
        }
        sendResponse({ ok: true, data });
      })
      .catch((err) => {
        clearActionBadge(sender?.tab?.id);
        sendResponse({
          ok: false,
          error: err?.message || `Could not reach ConsentGuard AI backend at ${API_BASE}`
        });
      });
    return true;
  }

  if (message.type === "ANALYZE_PAGE_FOR_PANEL") {
    fetch(`${API_BASE}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message.payload)
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(await parseErrorMessage(res));
        }
        return res.json();
      })
      .then((data) => {
        setRiskBadge(data?.risk_score, data?.risk_level, sender?.tab?.id);
        sendResponse({ ok: true, data });
      })
      .catch((err) => {
        clearActionBadge(sender?.tab?.id);
        sendResponse({
          ok: false,
          error: err?.message || `Could not reach ConsentGuard AI backend at ${API_BASE}`
        });
      });
    return true;
  }

  return false;
});
