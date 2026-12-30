/* ConsentGuard AI background service worker */

const API_BASE = "http://127.0.0.1:8000";

const LEVEL_COLORS = {
  Low: "#10b981",
  Medium: "#f59e0b",
  High: "#f97316",
  Critical: "#ef4444"
};

function updateActionBadge(score, level, tabId) {
  const color = LEVEL_COLORS[level] || "#64748b";
  const text = typeof score === "number" ? String(score) : "";
  const opts = tabId ? { text, tabId } : { text };
  const colorOpts = tabId ? { color, tabId } : { color };
  chrome.action.setBadgeText(opts);
  chrome.action.setBadgeBackgroundColor(colorOpts);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;

  if (message.type === "UPDATE_BADGE") {
    updateActionBadge(message.risk_score, message.risk_level, sender?.tab?.id);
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
        const score = data?.privacy_score?.risk_score;
        const level = data?.privacy_score?.risk_level;
        if (typeof score === "number") {
          updateActionBadge(score, level, sender?.tab?.id);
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
        updateActionBadge(data.risk_score, data.risk_level, sender?.tab?.id);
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
