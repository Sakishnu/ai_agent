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

    if (updateBadge && typeof data.risk_score === "number" && chrome?.runtime?.sendMessage) {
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

function renderAgentPopupResult(container, data) {
  const scoreObj = data.privacy_score || {};
  const level = scoreObj.risk_level || "Low";
  const levelLower = level.toLowerCase();
  const boxRiskClass =
    levelLower === "critical" || levelLower === "high"
      ? "risk-high"
      : levelLower === "medium"
      ? "risk-medium"
      : "risk-low";
  const pillClass = levelClass(level === "Critical" ? "high" : level);
  const m = computeMetrics(scoreObj);

  container.innerHTML = `
    <div class="agent-score-box ${boxRiskClass}">
      <div class="agent-score-top">
        <span class="agent-big-score">${escapeHtml(m.overallScore)} / 100</span>
        <span class="agent-risk-badge ${pillClass}">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 2L4 5.5V11.5C4 16.8 7.4 21.6 12 23C16.6 21.6 20 16.8 20 11.5V5.5L12 2Z"></path>
            <path d="M9.5 12l2 2 3.5-3.5"></path>
          </svg>
          ${escapeHtml(level).toUpperCase()} RISK
        </span>
      </div>
      <div class="agent-metrics-grid">
        <div class="agent-metric">
          <div class="agent-metric-lbl">Overall Score</div>
          <div class="agent-metric-val">${escapeHtml(m.overallScore)} / 100</div>
          <div class="agent-metric-sub">All 5 categories (unknown adds 0, not safe).</div>
        </div>
        <div class="agent-metric">
          <div class="agent-metric-lbl">Assessed Score</div>
          <div class="agent-metric-val">${escapeHtml(m.assessedScore)} / 100</div>
          <div class="agent-metric-sub">Disclosed items only (${escapeHtml(m.coveragePct)}% covered).</div>
        </div>
        <div class="agent-metric">
          <div class="agent-metric-lbl">Coverage</div>
          <div class="agent-metric-val">${escapeHtml(m.coveragePct)}%</div>
        </div>
        <div class="agent-metric">
          <div class="agent-metric-lbl">Confidence</div>
          <div class="agent-metric-val">${escapeHtml(m.confidence)}</div>
        </div>
      </div>
    </div>
  `;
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
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
      response = await chrome.tabs.sendMessage(tab.id, { type: "SCAN_PAGE" });
    }

    if (!response || !response.ok) {
      throw new Error(response?.error || "Failed to read page DOM");
    }

    const pageInfo = response.data;
    scanResultEl.innerHTML = `<div class="empty-state">Running ConsentGuard AI agent...</div>`;
    const res = await fetch(`${API_BASE}/api/agent/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: pageInfo.url,
        page_title: pageInfo.page_title,
        observed_text: pageInfo.text,
        signals: pageInfo.signals,
        privacy_policy_url: pageInfo.privacy_policy_url,
        banner_action_available: pageInfo.banner_action_available
      })
    });
    if (!res.ok) {
      throw new Error(`API returned status ${res.status}`);
    }
    const agentData = await res.json();
    renderAgentPopupResult(scanResultEl, agentData);

    const score = agentData?.privacy_score?.risk_score;
    const level = agentData?.privacy_score?.risk_level;
    if (typeof score === "number" && chrome?.runtime?.sendMessage) {
      chrome.runtime.sendMessage({
        type: "UPDATE_BADGE",
        risk_score: score,
        risk_level: level
      });
    }
    if (pageInfo.text.trim() || pageInfo.signals.consent_banner_detected) {
      fetch(`${API_BASE}/api/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pageInfo)
      }).catch(() => {});
    }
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

    const itemsById = new Map(hist.items.map((item) => [String(item.id), item]));

    historyListEl.innerHTML = hist.items
      .map(
        (item) => `
      <div class="history-item">
        <div class="history-row">
          <div class="history-meta">
            <div class="history-domain">${escapeHtml(item.domain)}</div>
            <div class="history-date">${escapeHtml(new Date(item.created_at).toLocaleString())}</div>
          </div>
          <span class="severity-tag ${levelClass(item.risk_level)}">${escapeHtml(item.risk_score)} ${escapeHtml(item.risk_level)}</span>
          <button class="btn btn-secondary btn-sm view-item-btn" data-id="${escapeHtml(item.id)}" title="View Past Score" aria-label="View Past Score">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
              <circle cx="12" cy="12" r="3"></circle>
            </svg>
          </button>
          <button class="btn btn-secondary btn-sm delete-item-btn" data-id="${escapeHtml(item.id)}">Del</button>
        </div>
        <div class="history-detail" id="history-detail-${escapeHtml(item.id)}" style="display:none;"></div>
      </div>`
      )
      .join("");

    historyListEl.querySelectorAll(".view-item-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-id");
        const detailEl = document.getElementById(`history-detail-${id}`);
        const item = itemsById.get(String(id));
        if (!detailEl || !item) return;

        const isVisible = detailEl.style.display !== "none";
        if (isVisible) {
          detailEl.style.display = "none";
          return;
        }

        const findings = item.findings || [];
        const findingsHtml = findings.length
          ? findings
              .slice(0, 4)
              .map(
                (f) => `<div style="margin-top:4px;">&bull; <strong>${escapeHtml(f.title)}</strong> (${escapeHtml(f.severity)})</div>`
              )
              .join("")
          : `<div style="margin-top:4px;color:var(--muted);">No risky clauses recorded.</div>`;

        detailEl.innerHTML = `
          <div class="history-detail-head">
            <span>Past Score: ${escapeHtml(item.risk_score)} / 100 (${escapeHtml(item.risk_level)})</span>
          </div>
          <div style="color:var(--muted);margin-bottom:4px;word-break:break-all;">${escapeHtml(item.url)}</div>
          <div>${escapeHtml(item.summary)}</div>
          ${findingsHtml}
        `;
        detailEl.style.display = "block";
      });
    });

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
  const domainInput = manualUrlEl.value.trim();

  if (!text && !domainInput) {
    manualResultEl.innerHTML = `<div class="empty-state">Please paste policy text or enter a URL (http:// or https://).</div>`;
    return;
  }

  const url = domainInput
    ? /^https?:\/\//i.test(domainInput)
      ? domainInput
      : `https://${domainInput}`
    : "https://manual-input.local";

  analyzeTextBtn.disabled = true;
  manualResultEl.innerHTML = `<div class="empty-state">Analyzing...</div>`;

  try {
    if (!text && domainInput) {
      const res = await fetch(`${API_BASE}/api/agent/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url,
          page_title: "Manual URL Analysis",
          observed_text: "",
          banner_action_available: "unknown"
        })
      });
      if (!res.ok) throw new Error(`API returned status ${res.status}`);
      const agentData = await res.json();
      renderAgentPopupResult(manualResultEl, agentData);
    } else {
      const scoreRes = await fetch(`${API_BASE}/api/score`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text })
      });
      if (!scoreRes.ok) throw new Error(`API returned status ${scoreRes.status}`);
      const scoreData = await scoreRes.json();
      renderAgentPopupResult(manualResultEl, { privacy_score: scoreData });

      fetch(`${API_BASE}/api/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, page_title: "Manual Text Analysis", text })
      }).catch(() => {});
    }
  } catch (err) {
    manualResultEl.innerHTML = `<div class="error-box">Analysis failed: ${escapeHtml(err.message)}</div>`;
  } finally {
    analyzeTextBtn.disabled = false;
  }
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
