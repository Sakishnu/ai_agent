/* ConsentGuard AI popup controller */

const API_BASE = "http://127.0.0.1:8000";

const backendStatusEl = document.getElementById("backendStatus");
const currentDomainEl = document.getElementById("currentDomain");
const extractPolicyBtn = document.getElementById("extractPolicyBtn");
const scanPageBtn = document.getElementById("scanPageBtn");
const scanResultEl = document.getElementById("scanResult");

const manualTextEl = document.getElementById("manualText");
const manualUrlEl = document.getElementById("manualUrl");
const analyzeTextBtn = document.getElementById("analyzeTextBtn");
const manualResultEl = document.getElementById("manualResult");

const statsBarEl = document.getElementById("statsBar");
const historyListEl = document.getElementById("historyList");
const refreshHistoryBtn = document.getElementById("refreshHistoryBtn");
const clearHistoryBtn = document.getElementById("clearHistoryBtn");

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function levelClass(level) {
  return `level-${String(level || "low").toLowerCase()}`;
}

async function checkBackendHealth() {
  try {
    const res = await fetch(`${API_BASE}/health`);
    if (!res.ok) throw new Error("Unhealthy response");
    backendStatusEl.textContent = "API Online";
    backendStatusEl.className = "status-pill status-online";
    return true;
  } catch {
    backendStatusEl.textContent = "API Offline";
    backendStatusEl.className = "status-pill status-offline";
    return false;
  }
}

function renderAnalysis(container, data) {
  const sig = data.signals || {};
  const chips = [];
  if (sig.consent_banner_detected) chips.push({ text: "Banner Detected", warn: false });
  if (sig.prechecked_boxes > 0) chips.push({ text: `${sig.prechecked_boxes} Pre-checked Box(es)`, warn: true });
  if (sig.missing_reject_all) chips.push({ text: "No Reject All", warn: true });
  if (sig.forced_overlay) chips.push({ text: "Blocking Overlay", warn: true });
  if (sig.third_party_scripts_count > 0) {
    chips.push({ text: `${sig.third_party_scripts_count} 3rd-Party Scripts`, warn: sig.third_party_scripts_count > 10 });
  }

  const chipsHtml = chips.length
    ? `<div class="chips">${chips
        .map((c) => `<span class="chip ${c.warn ? "chip-warn" : ""}">${escapeHtml(c.text)}</span>`)
        .join("")}</div>`
    : "";

  const findingsHtml = data.findings && data.findings.length
    ? `<div class="section-title">Detected Risks (${data.findings.length})</div>` +
      data.findings
        .map(
          (f) => `
        <div class="finding-card">
          <div class="finding-header">
            <span class="finding-title">${escapeHtml(f.title)}</span>
            <span class="severity-tag ${levelClass(f.severity)}">${escapeHtml(f.severity)}</span>
          </div>
          <p class="finding-desc">${escapeHtml(f.description)}</p>
          ${f.evidence ? `<div class="finding-evidence">${escapeHtml(f.evidence)}</div>` : ""}
          <div class="finding-rec">Tip: ${escapeHtml(f.recommendation)}</div>
        </div>`
        )
        .join("")
    : `<div class="empty-state">No risky consent clauses or dark patterns detected.</div>`;

  container.innerHTML = `
    <div class="score-card">
      <div class="score-badge ${levelClass(data.risk_level)}">
        <span class="score-number">${escapeHtml(data.risk_score)}</span>
        <span class="score-label">${escapeHtml(data.risk_level)}</span>
      </div>
      <div class="summary-text">${escapeHtml(data.summary)}</div>
    </div>
    ${chipsHtml}
    ${findingsHtml}
  `;
}

async function analyzePayload(payload, targetContainer, updateBadge = false) {
  targetContainer.innerHTML = `<div class="empty-state">Analyzing consent &amp; privacy signals...</div>`;
  try {
    const res = await fetch(`${API_BASE}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      throw new Error(`API returned status ${res.status}`);
    }
    const data = await res.json();
    renderAnalysis(targetContainer, data);

    if (updateBadge && chrome?.runtime?.sendMessage) {
      chrome.runtime.sendMessage({
        type: "UPDATE_BADGE",
        risk_score: data.risk_score,
        risk_level: data.risk_level
      });
    }
  } catch (err) {
    targetContainer.innerHTML = `
      <div class="error-box">
        Could not reach ConsentGuard AI backend at <code>${escapeHtml(API_BASE)}</code>.<br/>
        Start the FastAPI server first, then try again.<br/><small>${escapeHtml(err.message)}</small>
      </div>
    `;
  }
}

async function scanActiveTab() {
  scanPageBtn.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id || !tab.url || !tab.url.startsWith("http")) {
      currentDomainEl.textContent = "Unsupported tab";
      scanResultEl.innerHTML = `<div class="empty-state">Open an HTTP/HTTPS webpage to scan its consent signals.</div>`;
      return;
    }

    currentDomainEl.textContent = new URL(tab.url).hostname;

    let response;
    try {
      response = await chrome.tabs.sendMessage(tab.id, { type: "SCAN_PAGE" });
    } catch {
      // Inject content script if the tab was open before extension reload
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
      response = await chrome.tabs.sendMessage(tab.id, { type: "SCAN_PAGE" });
    }

    if (!response || !response.ok) {
      throw new Error(response?.error || "Failed to read page DOM");
    }

    await analyzePayload(response.data, scanResultEl, true);
  } catch (err) {
    scanResultEl.innerHTML = `<div class="error-box">Scan failed: ${escapeHtml(err.message)}</div>`;
  } finally {
    scanPageBtn.disabled = false;
  }
}

async function loadHistory() {
  historyListEl.innerHTML = `<div class="empty-state">Loading history...</div>`;
  try {
    const [histRes, statsRes] = await Promise.all([
      fetch(`${API_BASE}/api/history?limit=25`),
      fetch(`${API_BASE}/api/stats`)
    ]);
    if (!histRes.ok || !statsRes.ok) throw new Error("Failed to fetch history");

    const hist = await histRes.json();
    const stats = await statsRes.json();

    statsBarEl.innerHTML = `
      <div class="stat-box">
        <div class="stat-value">${escapeHtml(stats.total_scans)}</div>
        <div class="stat-label">Total Scans</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">${escapeHtml(stats.average_risk_score)}</div>
        <div class="stat-label">Avg Risk</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">${escapeHtml(stats.high_risk_count)}</div>
        <div class="stat-label">High/Critical</div>
      </div>
    `;

    if (!hist.items || hist.items.length === 0) {
      historyListEl.innerHTML = `<div class="empty-state">No scan history yet.</div>`;
      return;
    }

    historyListEl.innerHTML = hist.items
      .map(
        (item) => `
      <div class="history-item">
        <div class="history-meta">
          <div class="history-domain">${escapeHtml(item.domain)}</div>
          <div class="history-date">${escapeHtml(new Date(item.created_at).toLocaleString())}</div>
        </div>
        <span class="severity-tag ${levelClass(item.risk_level)}">${escapeHtml(item.risk_score)} ${escapeHtml(item.risk_level)}</span>
        <button class="btn btn-secondary btn-sm delete-item-btn" data-id="${escapeHtml(item.id)}">Del</button>
      </div>`
      )
      .join("");

    historyListEl.querySelectorAll(".delete-item-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-id");
        await fetch(`${API_BASE}/api/history/${id}`, { method: "DELETE" });
        await loadHistory();
      });
    });
  } catch {
    statsBarEl.innerHTML = "";
    historyListEl.innerHTML = `<div class="error-box">History unavailable while backend is offline.</div>`;
  }
}

// Tab switching
document.querySelectorAll(".tab").forEach((tabBtn) => {
  tabBtn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => {
      t.classList.remove("active");
      t.setAttribute("aria-selected", "false");
    });
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));

    tabBtn.classList.add("active");
    tabBtn.setAttribute("aria-selected", "true");
    const target = tabBtn.getAttribute("data-tab");
    document.getElementById(`tab-${target}`).classList.add("active");

    if (target === "history") {
      loadHistory();
    }
  });
});

scanPageBtn.addEventListener("click", scanActiveTab);

function renderExtractedPolicy(container, data) {
  if (!data.success) {
    container.innerHTML = `
      <div class="error-box">
        <strong>Privacy Policy Unavailable</strong><br/>
        ${escapeHtml(data.error_message || "Could not retrieve the privacy policy for this website.")}
      </div>
    `;
    return;
  }

  const sectionsHtml = (data.sections || [])
    .map(
      (sec) => `
      <div class="finding-card">
        <div class="finding-header">
          <span class="finding-title">${escapeHtml(sec.heading)}</span>
          <span class="chip">H${escapeHtml(sec.level)}</span>
        </div>
        <p class="finding-desc">${escapeHtml(sec.content)}</p>
      </div>`
    )
    .join("");

  const refsHtml = (data.source_references || [])
    .slice(0, 5)
    .map((ref) => `<div class="finding-evidence">${escapeHtml(ref)}</div>`)
    .join("");

  container.innerHTML = `
    <div class="score-card">
      <div>
        <div class="section-title">Extracted Privacy Policy</div>
        <div class="summary-text">${escapeHtml(data.page_title || data.source_url)}</div>
      </div>
    </div>
    <div class="section-title">Source References</div>
    ${refsHtml}
    <div class="section-title" style="margin-top:8px;">Sections (${escapeHtml((data.sections || []).length)})</div>
    ${sectionsHtml}
  `;
}

async function extractPolicyForActiveTab() {
  extractPolicyBtn.disabled = true;
  scanResultEl.innerHTML = `<div class="empty-state">Locating and extracting Privacy Policy...</div>`;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id || !tab.url || !tab.url.startsWith("http")) {
      scanResultEl.innerHTML = `<div class="empty-state">Open an HTTP/HTTPS webpage to extract its Privacy Policy.</div>`;
      return;
    }

    currentDomainEl.textContent = new URL(tab.url).hostname;
    let pageData = { url: tab.url, privacy_policy_url: null };
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { type: "SCAN_PAGE" });
      if (response && response.ok && response.data) {
        pageData = response.data;
      }
    } catch {
      // Fallback: let backend fetch tab.url directly
    }

    const res = await fetch(`${API_BASE}/api/extract-policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: pageData.url || tab.url,
        policy_url: pageData.privacy_policy_url || null
      })
    });
    if (!res.ok) {
      throw new Error(`API returned status ${res.status}`);
    }
    const data = await res.json();
    renderExtractedPolicy(scanResultEl, data);
  } catch (err) {
    scanResultEl.innerHTML = `<div class="error-box">Policy extraction failed: ${escapeHtml(err.message)}</div>`;
  } finally {
    extractPolicyBtn.disabled = false;
  }
}

extractPolicyBtn.addEventListener("click", extractPolicyForActiveTab);

analyzeTextBtn.addEventListener("click", async () => {
  const text = manualTextEl.value.trim();
  if (!text) {
    manualResultEl.innerHTML = `<div class="empty-state">Please paste some consent or privacy policy text first.</div>`;
    return;
  }
  const domainInput = manualUrlEl.value.trim();
  const url = domainInput ? (domainInput.includes("://") ? domainInput : `https://${domainInput}`) : "https://manual-input.local";
  await analyzePayload({ url, page_title: "Manual Text Analysis", text }, manualResultEl, false);
});

refreshHistoryBtn.addEventListener("click", loadHistory);

clearHistoryBtn.addEventListener("click", async () => {
  await fetch(`${API_BASE}/api/history`, { method: "DELETE" });
  await loadHistory();
});

// Initialize on popup open
(async () => {
  const online = await checkBackendHealth();
  if (online) {
    await scanActiveTab();
  }
})();
