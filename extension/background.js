/* ConsentGuard AI background service worker */

const API_BASE = "http://127.0.0.1:8000";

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

function updateActionBadge({ score, level, scorecardColor, confidenceLevel, tabId }) {
  let color = SCORECARD_COLORS.green;
  let text = "";

  if (confidenceLevel === "insufficient_data") {
    // Do not display a fourth risk badge colour or misleading Low Risk badge when unassessed
    text = "";
  } else {
    color = SCORECARD_COLORS[scorecardColor] || LEGACY_LEVEL_COLORS[level] || "";
    text = typeof score === "number" && color ? String(score) : "";
  }

  const opts = tabId ? { text, tabId } : { text };
  chrome.action.setBadgeText(opts);
  if (color) {
    const colorOpts = tabId ? { color, tabId } : { color };
    chrome.action.setBadgeBackgroundColor(colorOpts);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;

  if (message.type === "UPDATE_BADGE") {
    updateActionBadge({
      score: message.risk_score,
      level: message.risk_level,
      scorecardColor: message.scorecard_color,
      confidenceLevel: message.confidence_level,
      tabId: sender?.tab?.id
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "RUN_AGENT_WORKFLOW") {
    fetch(`${API_BASE}/api/agent/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message.payload)
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Backend returned HTTP ${res.status}`);
        }
        return res.json();
      })
      .then((data) => {
        const ps = data?.privacy_score;
        if (ps) {
          updateActionBadge({
            score: ps.risk_score,
            level: ps.risk_level,
            scorecardColor: ps.scorecard_color,
            confidenceLevel: ps.confidence_level,
            tabId: sender?.tab?.id
          });
        }
        sendResponse({ ok: true, data });
      })
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err?.message || "Could not reach ConsentGuard AI backend at http://127.0.0.1:8000"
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
          throw new Error(`Backend returned HTTP ${res.status}`);
        }
        return res.json();
      })
      .then((data) => {
        updateActionBadge({
          score: data.risk_score,
          level: data.risk_level,
          tabId: sender?.tab?.id
        });
        sendResponse({ ok: true, data });
      })
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err?.message || "Could not reach ConsentGuard AI backend at http://127.0.0.1:8000"
        });
      });
    return true; // Keep message channel open for async fetch
  }

  return false;
});
