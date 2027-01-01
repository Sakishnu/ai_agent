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
    return {
      colorClass: "",
      pillText: "",
      isUnassessed: true
    };
  }
  if (scoreObj.scorecard_color === "red") {
    return {
      colorClass: "sc-red",
      pillText: `▲ ${scoreObj.scorecard_level || "HIGH RISK"}`,
      isUnassessed: false
    };
  }
  if (scoreObj.scorecard_color === "yellow") {
    return {
      colorClass: "sc-yellow",
      pillText: `! ${scoreObj.scorecard_level || "MEDIUM RISK"}`,
      isUnassessed: false
    };
  }
  return {
    colorClass: "sc-green",
    pillText: `✓ ${scoreObj.scorecard_level || "LOW RISK"}`,
    isUnassessed: false
  };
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

function renderDimensionCard(dim, scoreSource) {
  let pillClass = "dim-not-specified";
  let pillText = "Not Specified";
  if (dim.has_conflict) {
    pillClass = "sc-yellow";
    pillText = "⚠ Conflict – Review";
  } else if (dim.status === "detected") {
    pillClass = "sc-red";
    pillText = "▲ Risk Found";
  } else if (dim.status === "absent_disclosed") {
    pillClass = "sc-green";
    pillText = "✓ Limited";
  }

  const subCats = Array.isArray(dim.sub_categories) ? dim.sub_categories : [];
  const subCatsHtml = subCats.length
    ? `<div class="subcat-chips">${subCats
        .map((sc) => `<span class="subcat-chip">${escapeHtml(sc)}</span>`)
        .join("")}</div>`
    : "";

  const evSourceLabel = getEvidenceSourceLabel(scoreSource);
  let evidenceHtml = "";
  if (dim.has_conflict) {
    const riskItems = (dim.risk_evidence || [])
      .map((e) => `<div class="finding-evidence ev-risk">&ldquo;${escapeHtml(e)}&rdquo;</div>`)
      .join("");
    const safeItems = (dim.safe_evidence || [])
      .map((e) => `<div class="finding-evidence ev-safe">&ldquo;${escapeHtml(e)}&rdquo;</div>`)
      .join("");
    evidenceHtml = `
      <div class="ev-group-label">Risk-indicating ${escapeHtml(evSourceLabel.toLowerCase())}:</div>
      ${riskItems || `<div class="finding-evidence ev-risk">No direct risk excerpt returned.</div>`}
      <div class="ev-group-label">Limiting ${escapeHtml(evSourceLabel.toLowerCase())}:</div>
      ${safeItems || `<div class="finding-evidence ev-safe">No direct limiting excerpt returned.</div>`}
    `;
  } else if (dim.evidence && dim.evidence.length) {
    const evClass = dim.status === "absent_disclosed" ? "ev-safe" : "ev-risk";
    evidenceHtml = `
      <div class="ev-group-label">${escapeHtml(evSourceLabel)}:</div>
      ${dim.evidence
        .map((e) => `<div class="finding-evidence ${evClass}">&ldquo;${escapeHtml(e)}&rdquo;</div>`)
        .join("")}
    `;
  } else if (dim.status === "detected") {
    evidenceHtml = `<div class="finding-evidence ev-risk">No direct excerpt was returned for this category.</div>`;
  }

  const recLabel = dim.has_conflict
    ? "Review:"
    : dim.status === "detected"
    ? "Action:"
    : dim.status === "unknown"
    ? "Verify (Missing Disclosure):"
    : "Note:";
  const recClass = dim.status === "unknown" ? "finding-rec rec-verify" : "finding-rec";

  return `
    <div class="dim-card">
      <div class="dim-header">
        <span class="dim-title">${escapeHtml(dim.label)}</span>
        <span class="dim-pill ${pillClass}">${escapeHtml(pillText)}</span>
      </div>
      <p class="finding-desc">${escapeHtml(dim.explanation)}</p>
      ${subCatsHtml}
      ${evidenceHtml}
      ${dim.recommendation ? `<div class="${recClass}"><strong>${escapeHtml(recLabel)}</strong> ${escapeHtml(dim.recommendation)}</div>` : ""}
    </div>
  `;
}

function renderScorecard(container, scoreObj, options = {}) {
  const visual = getScorecardVisual(scoreObj);
  const coveragePct = typeof scoreObj.coverage_percent === "number" ? scoreObj.coverage_percent : 0;
  const confidenceText = formatConfidenceLabel(scoreObj.confidence_level);
  const scoreSource = scoreObj.score_source || "manual_text";
  const sourceText = formatSourceLabel(scoreSource);
  const policyExtracted = options.policyExtracted !== undefined ? Boolean(options.policyExtracted) : scoreSource === "privacy_policy";
  const isFallback = scoreSource === "observed_text_fallback" || (options.observedBehaviour && !policyExtracted);
  const overallScoreText = `${scoreObj.risk_score ?? 0} / 100`;
  const hasAssessedScore = typeof scoreObj.assessed_risk_score === "number";
  const assessedScoreHtml = hasAssessedScore
    ? `<div class="score-tile">
         <span class="meta-key">Assessed Score</span>
         <div class="score-tile-val">${escapeHtml(scoreObj.assessed_risk_score)} / 100</div>
         <div class="score-tile-hint">Disclosed items only (${escapeHtml(coveragePct)}% covered).</div>
       </div>`
    : "";

  const extractionError = String(options.extractionError || "").trim();
  const hasExtractionFailure = !policyExtracted && Boolean(extractionError);
  const unassessedTitle = hasExtractionFailure
    ? "Privacy policy could not be retrieved."
    : policyExtracted
    ? "Privacy policy was retrieved, but no categories could be assessed."
    : "No privacy categories could be assessed from the available text.";
  const unassessedDetail = hasExtractionFailure
    ? "The policy fetch failed, so this result does not prove the policy contains no disclosures."
    : policyExtracted
    ? "No disclosures matched the 5 tracked categories. Missing information is not evidence of safety — please open and review the privacy policy directly."
    : "Missing information is not evidence of safety. Please open and review the website's privacy policy directly.";
  const unassessedErrorHtml = hasExtractionFailure
    ? `<div class="finding-evidence ev-risk" style="margin-top:6px;"><strong>Error:</strong> ${escapeHtml(extractionError)}</div>`
    : "";

  const scoreSummaryHtml = visual.isUnassessed
    ? `<div class="unassessed-notice" role="status" aria-live="polite">
         <div><strong>${escapeHtml(unassessedTitle)}</strong></div>
         <div class="unassessed-note">${escapeHtml(unassessedDetail)}</div>
         ${unassessedErrorHtml}
         <div class="scorecard-meta">
           <div class="meta-tile">
             <span class="meta-key">Coverage</span>
             <span class="meta-val">${escapeHtml(coveragePct)}%</span>
           </div>
           <div class="meta-tile">
             <span class="meta-key">Confidence</span>
             <span class="meta-val">${escapeHtml(confidenceText)}</span>
           </div>
         </div>
       </div>`
    : `<div class="scorecard-banner ${visual.colorClass}" role="status" aria-live="polite">
         <div class="scorecard-top">
           <span class="scorecard-score">${escapeHtml(overallScoreText)}</span>
           <span class="scorecard-pill ${visual.colorClass}">${escapeHtml(visual.pillText)}</span>
         </div>
         <div class="scorecard-split">
           <div class="score-tile">
             <span class="meta-key">Overall Score</span>
             <div class="score-tile-val">${escapeHtml(overallScoreText)}</div>
             <div class="score-tile-hint">All 5 categories (unknown adds 0, not safe).</div>
           </div>
           ${assessedScoreHtml}
         </div>
         <div class="scorecard-meta">
           <div class="meta-tile">
             <span class="meta-key">Coverage</span>
             <span class="meta-val">${escapeHtml(coveragePct)}%</span>
           </div>
           <div class="meta-tile">
             <span class="meta-key">Confidence</span>
             <span class="meta-val">${escapeHtml(confidenceText)}</span>
           </div>
         </div>
       </div>`;

  const conflictCount = Number(scoreObj.conflict_count || 0);
  const conflictBannerHtml = conflictCount > 0
    ? `<div class="conflict-alert"><strong>⚠ ${escapeHtml(conflictCount)} Conflicting Statement(s):</strong> Text contains both risk and limiting wording. Please review carefully (does not prove deception).</div>`
    : "";

  const dimensions = Array.isArray(scoreObj.dimensions) ? scoreObj.dimensions : [];
  const detectedDims = dimensions
    .filter((d) => d.status === "detected")
    .slice()
    .sort((a, b) => Number(Boolean(b.has_conflict)) - Number(Boolean(a.has_conflict)) || (b.weight || 0) - (a.weight || 0));
  const topDims = detectedDims.slice(0, 3);
  const obs = options.observedBehaviour;
  const obsNotes = buildObservedNotes(obs);
  const hasActionableObs = Boolean(
    obs && (obs.prechecked_boxes > 0 || obs.missing_reject_all || obs.forced_overlay)
  );

  let topFindingsInner = "";
  if (topDims.length > 0) {
    const originNote = scoreSource === "manual_text"
      ? `<p class="source-note">Findings from the text you submitted.</p>`
      : isFallback
      ? `<p class="source-note">Observation-based findings from page text — full privacy policy was not confirmed.</p>`
      : `<p class="source-note">Findings from extracted privacy policy statements.</p>`;
    topFindingsInner = `${originNote}<ul class="top-findings-list">${topDims
      .map((d) => {
        const snippet = (d.risk_evidence && d.risk_evidence[0]) || (d.evidence && d.evidence[0]) || "";
        const tag = d.has_conflict ? " (Conflicting statements)" : "";
        return `<li><strong>${escapeHtml(d.label)}</strong>${escapeHtml(tag)}${
          snippet ? `<div class="finding-evidence ev-risk" style="margin-top:3px;">&ldquo;${escapeHtml(snippet)}&rdquo;</div>` : ""
        }</li>`;
      })
      .join("")}</ul>`;
  } else if (visual.isUnassessed) {
    if (hasActionableObs) {
      topFindingsInner = `<p class="source-note">Policy disclosures were unavailable. Website observations only (not confirmed policy violations):</p>
        <ul class="top-findings-list">${obsNotes.slice(0, 3).map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>`;
    } else {
      topFindingsInner = `<div class="finding-desc" style="margin-bottom:0;">No privacy statements were available to confirm risks or safety.</div>`;
    }
  } else if (Number(scoreObj.unknown_count || 0) > 0) {
    topFindingsInner = `<div class="finding-desc" style="margin-bottom:0;">No risk statements were matched in disclosed items; ${escapeHtml(
      scoreObj.unknown_count
    )} category/categories remain unspecified (not verified safe).</div>`;
  } else {
    topFindingsInner = `<div class="finding-desc" style="margin-bottom:0;">All 5 privacy categories were explicitly limited in the disclosed text.</div>`;
  }

  const topFindingsHtml = `
    <div class="section-title">Top Findings</div>
    <div class="top-findings-card">${topFindingsInner}</div>
  `;

  // Observed website behaviour chips (kept strictly separate from policy scorecard)
  let observedHtml = "";
  if (obs) {
    const chips = [];
    if (obs.consent_banner_detected) chips.push({ text: "Banner Detected", warn: false });
    if (obs.prechecked_boxes > 0) chips.push({ text: `${obs.prechecked_boxes} Pre-checked Box(es)`, warn: true });
    if (obs.missing_reject_all) chips.push({ text: "No Reject All", warn: true });
    if (obs.forced_overlay) chips.push({ text: "Blocking Overlay", warn: true });
    if (obs.third_party_scripts_count > 0) {
      chips.push({ text: `${obs.third_party_scripts_count} 3rd-Party Scripts`, warn: obs.third_party_scripts_count > 10 });
    }
    if (chips.length) {
      observedHtml = `
        <div class="section-title">Website Observations (Separate from Policy)</div>
        <div class="chips">${chips
          .map((c) => `<span class="chip ${c.warn ? "chip-warn" : ""}">${escapeHtml(c.text)}</span>`)
          .join("")}</div>
        <p class="obs-disclaimer">Observed website behaviour does not prove policy violations. Third-party script counts alone do not prove personal data is being shared.</p>
      `;
    }
  }

  const dimensionsHtml = dimensions.length
    ? `<div class="section-title">5 Privacy Risk Categories</div>` +
      dimensions.map((d) => renderDimensionCard(d, scoreSource)).join("")
    : `<div class="empty-state">No risk category breakdown available.</div>`;

  const recObj = options.recommendation;
  const recHtml = recObj
    ? `
      <div class="section-title">Recommendation</div>
      <div class="rec-card">
        <div>${escapeHtml(recObj.reason || "Review site privacy settings before consenting.")}</div>
        ${recObj.manual_guidance ? `<div class="finding-desc" style="margin-top:4px;margin-bottom:0;">${escapeHtml(recObj.manual_guidance)}</div>` : ""}
      </div>
    `
    : "";

  const rawPolicyUrl = options.policyUrl || "";
  const pageUrl = options.pageUrl || "";
  const hasDistinctPolicyUrl =
    Boolean(policyExtracted && rawPolicyUrl) &&
    normalizeComparableUrl(rawPolicyUrl) !== normalizeComparableUrl(pageUrl);

  const refsInnerHtml = hasDistinctPolicyUrl
    ? `<div class="refs-item"><strong>Privacy policy analysed:</strong> ${escapeHtml(rawPolicyUrl)}</div>
       ${pageUrl ? `<div class="refs-item"><strong>Website scanned:</strong> ${escapeHtml(pageUrl)}</div>` : ""}`
    : hasExtractionFailure
    ? `${pageUrl ? `<div class="refs-item"><strong>Website scanned:</strong> ${escapeHtml(pageUrl)}</div>` : ""}
       <div class="refs-item"><strong>Privacy policy analysed:</strong> Retrieval failed (${escapeHtml(extractionError)}).</div>`
    : `${pageUrl ? `<div class="refs-item"><strong>Website scanned:</strong> ${escapeHtml(pageUrl)}</div>` : ""}
       <div class="refs-item"><strong>Privacy policy analysed:</strong> ${
         scoreSource === "manual_text"
           ? "Submitted text (no policy URL provided)."
           : "Not retrieved during this scan (page text analysed as fallback)."
       }</div>`;

  const refsHtml = `
    <details class="refs-details" open>
      <summary>Source References</summary>
      ${refsInnerHtml}
      <div class="refs-item"><strong>Source type:</strong> ${escapeHtml(sourceText)}</div>
    </details>
  `;

  container.innerHTML = `
    ${scoreSummaryHtml}
    ${conflictBannerHtml}
    ${topFindingsHtml}
    ${recHtml}
    ${observedHtml}
    ${dimensionsHtml}
    ${refsHtml}
    <div class="disclaimer-note">${escapeHtml(scoreObj.disclaimer || "Prototype estimate only — not legal advice.")}</div>
  `;
}

async function runScorecardForPage(pageData, targetContainer, updateBadge = false) {
  targetContainer.innerHTML = `<div class="empty-state">Building Privacy Risk Scorecard...</div>`;
  try {
    const res = await fetch(`${API_BASE}/api/agent/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: pageData.url,
        page_title: pageData.page_title || "",
        observed_text: pageData.text || "",
        signals: pageData.signals || {},
        privacy_policy_url: pageData.privacy_policy_url || null,
        banner_action_available: pageData.banner_action_available || "unknown"
      })
    });
    if (!res.ok) {
      throw new Error(`API returned status ${res.status}`);
    }
    const data = await res.json();
    const scoreObj = data.privacy_score || {};
    renderScorecard(targetContainer, scoreObj, {
      observedBehaviour: data.observed_behaviour,
      policyExtracted: Boolean(data.policy_statements?.policy_extracted),
      extractionError: data.policy_statements?.extraction_error || "",
      recommendation: data.recommendation,
      pageUrl: pageData.url,
      policyUrl: data.policy_statements?.policy_url
    });

    if (updateBadge && typeof data.risk_score === "number" && chrome?.runtime?.sendMessage) {
      chrome.runtime.sendMessage({
        type: "UPDATE_BADGE",
        risk_score: scoreObj.risk_score,
        risk_level: scoreObj.risk_level,
        scorecard_color: scoreObj.scorecard_color,
        confidence_level: scoreObj.confidence_level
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

async function scoreManualText(text, targetContainer, pageUrl) {
  targetContainer.innerHTML = `<div class="empty-state">Building Privacy Risk Scorecard...</div>`;
  try {
    const res = await fetch(`${API_BASE}/api/score`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text })
    });
    if (!res.ok) {
      throw new Error(`API returned status ${res.status}`);
    }
    const scoreObj = await res.json();
    renderScorecard(targetContainer, scoreObj, { pageUrl });
  } catch (err) {
    targetContainer.innerHTML = `
      <div class="error-box">
        Could not reach ConsentGuard AI backend at <code>${escapeHtml(API_BASE)}</code>.<br/>
        Start the FastAPI server first, then try again.<br/><small>${escapeHtml(err.message)}</small>
      </div>
    `;
  }
}

async function analyzeManualUrl(url, targetContainer) {
  targetContainer.innerHTML = `<div class="empty-state">Running Manual URL Analysis...</div>`;
  try {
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
    if (!res.ok) {
      throw new Error(`API returned status ${res.status}`);
    }
    const agentData = await res.json();
    renderScorecard(targetContainer, agentData.privacy_score || {}, {
      observedBehaviour: agentData.observed_behaviour,
      policyExtracted: Boolean(agentData.policy_statements?.policy_extracted),
      extractionError: agentData.policy_statements?.extraction_error || "",
      recommendation: agentData.recommendation,
      pageUrl: agentData.url || url,
      policyUrl: agentData.policy_statements?.policy_url
    });
  } catch (err) {
    targetContainer.innerHTML = `
      <div class="error-box">
        Manual URL Analysis failed: ${escapeHtml(err.message)}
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
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
      response = await chrome.tabs.sendMessage(tab.id, { type: "SCAN_PAGE" });
    }

    if (!response || !response.ok) {
      throw new Error(response?.error || "Failed to read page DOM");
    }

    await runScorecardForPage(response.data, scanResultEl, true);
  } catch (err) {
    scanResultEl.innerHTML = `<div class="error-box">Scan failed: ${escapeHtml(err.message)}</div>`;
  } finally {
    scanPageBtn.disabled = false;
  }
}

const HISTORY_PAGE_SIZE = 10;
let historyOffset = 0;

function getHistoryBadge(item) {
  const label = item.scorecard_level || item.risk_level || "LOW RISK";
  let colorClass = "sc-green";
  if (item.scorecard_color === "red") colorClass = "sc-red";
  else if (item.scorecard_color === "yellow") colorClass = "sc-yellow";
  else if (item.scorecard_color === "green") colorClass = "sc-green";
  else {
    const legacy = String(item.risk_level || "").toLowerCase();
    if (legacy === "high" || legacy === "critical") colorClass = "sc-red";
    else if (legacy === "medium") colorClass = "sc-yellow";
  }
  return { colorClass, text: `${item.risk_score} ${label}` };
}

async function viewSavedScan(scanId) {
  historyListEl.innerHTML = `<div class="empty-state">Loading saved scan...</div>`;
  try {
    const res = await fetch(`${API_BASE}/api/history/${scanId}`);
    if (!res.ok) {
      throw new Error(res.status === 404 ? "Saved scan not found." : `HTTP ${res.status}`);
    }
    const item = await res.json();
    const savedAt = new Date(item.created_at).toLocaleString();
    historyListEl.innerHTML = `
      <div class="history-detail-bar">
        <button id="backToHistoryBtn" class="btn btn-secondary btn-sm">&larr; Back to History</button>
        <span class="history-date">${escapeHtml(savedAt)}</span>
      </div>
      <div id="savedScanContainer"></div>
    `;
    document.getElementById("backToHistoryBtn").addEventListener("click", () => loadHistory(historyOffset));
    const detailEl = document.getElementById("savedScanContainer");
    if (item.result_json && item.result_json.privacy_score) {
      const r = item.result_json;
      renderScorecard(detailEl, r.privacy_score, {
        observedBehaviour: r.observed_behaviour,
        policyExtracted: Boolean(r.policy_statements?.policy_extracted),
        extractionError: r.policy_statements?.extraction_error || "",
        recommendation: r.recommendation,
        pageUrl: r.url || item.url,
        policyUrl: r.policy_statements?.policy_url
      });
    } else {
      const badge = getHistoryBadge(item);
      const findingsHtml = (item.findings || []).length
        ? (item.findings || [])
            .map(
              (f) => `<div class="finding-card">
                <div class="finding-title">${escapeHtml(f.title)}</div>
                <p class="finding-desc">${escapeHtml(f.description)}</p>
                ${f.evidence ? `<div class="finding-evidence">${escapeHtml(f.evidence)}</div>` : ""}
              </div>`
            )
            .join("")
        : `<div class="empty-state">No detailed category breakdown stored for this legacy scan.</div>`;
      detailEl.innerHTML = `
        <div class="scorecard-banner ${badge.colorClass}">
          <div class="scorecard-top">
            <span class="scorecard-score">${escapeHtml(item.risk_score)} / 100</span>
            <span class="scorecard-pill ${badge.colorClass}">${escapeHtml(item.scorecard_level || item.risk_level)}</span>
          </div>
          <div class="finding-desc" style="margin-top:6px;">${escapeHtml(item.summary)}</div>
        </div>
        ${findingsHtml}
      `;
    }
  } catch (err) {
    historyListEl.innerHTML = `
      <div class="error-box">Could not load saved scan: ${escapeHtml(err.message)}</div>
      <div style="margin-top:8px;text-align:center;">
        <button id="backToHistoryBtn" class="btn btn-secondary btn-sm">&larr; Back to History</button>
      </div>
    `;
    document.getElementById("backToHistoryBtn").addEventListener("click", () => loadHistory(historyOffset));
  }
}

async function loadHistory(offset = 0) {
  historyOffset = Math.max(0, offset);
  historyListEl.innerHTML = `<div class="empty-state">Loading history...</div>`;
  try {
    const [histRes, statsRes] = await Promise.all([
      fetch(`${API_BASE}/api/history?limit=${HISTORY_PAGE_SIZE}&offset=${historyOffset}`),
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
      if (historyOffset > 0 && (hist.total || 0) > 0) {
        await loadHistory(Math.max(0, historyOffset - HISTORY_PAGE_SIZE));
        return;
      }
      historyListEl.innerHTML = `<div class="empty-state">No scan history yet.</div>`;
      return;
    }

    const total = Number(hist.total ?? hist.items.length);
    const itemsHtml = hist.items
      .map((item) => {
        const badge = getHistoryBadge(item);
        const title = item.page_title ? `${item.page_title}` : item.domain;
        const coverageText =
          typeof item.coverage_percent === "number"
            ? `${item.coverage_percent}% coverage`
            : "Legacy scan";
        return `
      <div class="history-item">
        <div class="history-row">
          <div class="history-meta">
            <div class="history-domain" title="${escapeHtml(item.url)}">${escapeHtml(title)}</div>
            <div class="history-sub">${escapeHtml(item.domain)} &bull; ${escapeHtml(coverageText)}</div>
            <div class="history-date">${escapeHtml(new Date(item.created_at).toLocaleString())}</div>
          </div>
          <div class="history-right">
            <span class="severity-tag ${badge.colorClass}">${escapeHtml(badge.text)}</span>
            <div class="history-actions">
              <button class="btn btn-secondary btn-sm view-item-btn" data-id="${escapeHtml(item.id)}" title="View Past Score" aria-label="View Past Score">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                  <circle cx="12" cy="12" r="3"></circle>
                </svg>
              </button>
              <button class="btn btn-secondary btn-sm delete-item-btn" data-id="${escapeHtml(item.id)}">Del</button>
            </div>
          </div>
        </div>
      </div>`;
      })
      .join("");

    const rangeStart = historyOffset + 1;
    const rangeEnd = historyOffset + hist.items.length;
    const showPager = total > HISTORY_PAGE_SIZE || historyOffset > 0;
    const pagerHtml = showPager
      ? `<div class="history-pager">
           <button id="histPrevBtn" class="btn btn-secondary btn-sm"${historyOffset <= 0 ? " disabled" : ""}>Prev</button>
           <span class="history-date">${escapeHtml(rangeStart)}–${escapeHtml(rangeEnd)} of ${escapeHtml(total)}</span>
           <button id="histNextBtn" class="btn btn-secondary btn-sm"${hist.has_more ? "" : " disabled"}>Next</button>
         </div>`
      : "";

    historyListEl.innerHTML = `${itemsHtml}${pagerHtml}`;

    historyListEl.querySelectorAll(".view-item-btn").forEach((btn) => {
      btn.addEventListener("click", () => viewSavedScan(btn.getAttribute("data-id")));
    });

    historyListEl.querySelectorAll(".delete-item-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-id");
        await fetch(`${API_BASE}/api/history/${id}`, { method: "DELETE" });
        await loadHistory(historyOffset);
      });
    });

    const prevBtn = document.getElementById("histPrevBtn");
    if (prevBtn) prevBtn.addEventListener("click", () => loadHistory(historyOffset - HISTORY_PAGE_SIZE));
    const nextBtn = document.getElementById("histNextBtn");
    if (nextBtn) nextBtn.addEventListener("click", () => loadHistory(historyOffset + HISTORY_PAGE_SIZE));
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
  try {
    if (!text && domainInput) {
      await analyzeManualUrl(url, manualResultEl);
    } else {
      await scoreManualText(text, manualResultEl, url);
    }
  } finally {
    analyzeTextBtn.disabled = false;
  }
});

refreshHistoryBtn.addEventListener("click", () => loadHistory(historyOffset));

clearHistoryBtn.addEventListener("click", async () => {
  await fetch(`${API_BASE}/api/history`, { method: "DELETE" });
  await loadHistory(0);
});

// Initialize on popup open
(async () => {
  const online = await checkBackendHealth();
  if (online) {
    await scanActiveTab();
  }
})();
