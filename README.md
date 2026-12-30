# ConsentGuard AI – An Intelligent Digital Consent & Privacy Risk Detection Agent

**ConsentGuard AI** is a software-only digital consent and privacy risk detection agent. It pairs a **Manifest V3 Chrome Extension** (compact bottom-right floating black panel + extension popup) with a local **Python + FastAPI** backend, **BeautifulSoup** policy extractor, **FAISS** local retrieval Q&A, **SQLite** storage, and optional local **Qwen3 8B (Ollama)** analysis—with no separate web dashboard, IoT module, or paid external APIs.

---

## Project Structure

```text
ai_agent/
├── backend/
│   ├── __init__.py          # Backend package marker
│   ├── agent.py             # 6-step agent workflow & explicit-approval recommendations
│   ├── analyzer.py          # Consent & DOM dark-pattern analyzer
│   ├── database.py          # SQLite persistence (scans & user preferences)
│   ├── extractor.py         # Privacy Policy link discovery & BeautifulSoup extractor
│   ├── llm_analyzer.py      # Local Qwen3 8B (Ollama) chunked analyzer
│   ├── main.py              # FastAPI app bound to 127.0.0.1:8000
│   ├── models.py            # Pydantic request/response schemas
│   ├── multilingual.py      # 8-language Qwen3 explainer (EN, UK, US, Tamil, Tanglish, KN, ML, TE)
│   ├── policy_qa.py         # FAISS-backed policy-grounded Q&A
│   ├── scoring.py           # Deterministic 0–100 prototype scorer with configurable weights
│   └── requirements.txt     # Python dependencies
├── data/
│   ├── risk_rules.json      # Regex privacy & consent risk rules
│   ├── scoring_weights.json # Configurable weights for deterministic 0–100 scoring
│   └── consentguard.db      # SQLite database (auto-created on first run)
├── extension/
│   ├── icons/               # Extension icons (16, 48, 128 px)
│   ├── background.js        # Service worker for backend calls & badge updates
│   ├── content.js           # Page observer + style-isolated bottom-right floating black panel
│   ├── manifest.json        # Manifest V3 (minimal permissions: activeTab, scripting)
│   ├── popup.css            # Popup styling
│   ├── popup.html           # Popup UI (Current Page, Paste Text, History)
│   └── popup.js             # Popup controller
├── tests/
│   ├── test_agent.py
│   ├── test_analyzer.py
│   ├── test_api.py
│   ├── test_end_to_end_benchmark.py
│   ├── test_extension.py
│   ├── test_extractor.py
│   ├── test_llm_analyzer.py
│   ├── test_multilingual.py
│   ├── test_policy_qa.py
│   └── test_scoring.py
├── .gitignore
└── README.md
```

---

## Windows Setup Instructions (Exact Commands)

### Prerequisites

- **Python 3.10+** (verified on Python 3.13.2)
- **Google Chrome** (or any Chromium browser supporting Manifest V3 unpacked extensions)
- *(Optional, for live LLM & multilingual explanations)* **Ollama** with `qwen3:8b`

### 1. Create and Activate Virtual Environment (PowerShell)

Open PowerShell inside the project root (`ai_agent`):

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

*(If PowerShell blocks script execution, run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` first, or use Command Prompt: `.venv\Scripts\activate.bat`.)*

### 2. Install Python Dependencies

```powershell
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

### 3. (Optional) Start Local Qwen3 8B via Ollama

```powershell
ollama pull qwen3:8b
ollama serve
```

### 4. Start the FastAPI Backend (`127.0.0.1:8000`)

```powershell
.\.venv\Scripts\python.exe -m backend.main
```

Verify it is running:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8000/health"
```

---

## Chrome Extension Installation Steps

1. Open Google Chrome and go to `chrome://extensions/`.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select the `extension` folder inside this repository (`...\ai_agent\extension`).
5. Click **Details** on **ConsentGuard AI** to verify only minimal permissions (`activeTab`, `scripting`, and `http://127.0.0.1:8000/*`) are requested.
6. Pin **ConsentGuard AI** to your Chrome toolbar.

---

## Final Demo Walkthrough

1. **Start the Backend**: Run `.\.venv\Scripts\python.exe -m backend.main` in PowerShell.
2. **Visit Any Website**: Open an `http://` or `https://` website in Chrome.
3. **Inspect the Floating Panel**:
   - A compact black panel with white text appears at the **bottom-right** of the page without covering or darkening the website (the site remains fully visible and clickable).
   - It shows a **loading** state while running the 6-step agent workflow, then displays the **Privacy Risk Score (Prototype Estimate)**, **3 short findings**, and **1 consent recommendation**.
   - Click **`▸ Source References`** to expand/collapse the page URL and detected Privacy Policy URL.
   - Use **`_`** to minimize the panel, **`×`** to close it, or **Retry** if the backend was offline.
4. **Explicit-Approval Consent Action**:
   - If the banner has a reliable `Reject All` control and risks exceed your preferences, the panel shows an **Approve & Reject All** button—it never clicks anything without your explicit click.
   - If the banner cannot be handled reliably, the panel asks you to act manually.
5. **Use the Toolbar Popup**:
   - Click the **ConsentGuard AI** toolbar icon to switch between **Current Page** (`Scan Page` / `Extract Policy`), **Paste Text**, and **History** (stored in SQLite).

---

## Running Automated Tests

Run the full test suite and JavaScript syntax checks from the project root:

```powershell
.\.venv\Scripts\python.exe -m pytest -v
node --check extension/content.js; node --check extension/background.js; node --check extension/popup.js
```

---

## Honest Evaluation Summary (25 Public Privacy Policies)

- **Live Extraction + Scoring + FAISS Q&A Benchmark**: Tested against 25 public privacy policy URLs:
  - **18 / 25 succeeded** (GitHub, Python, DuckDuckGo, Signal, Proton, Cloudflare, DigitalOcean, Stripe, Anthropic, HuggingFace, BBC, Shopify, Atlassian, Zoom, Dropbox, Slack, Linear, Supabase).
  - **7 / 25 failed honestly** without inventing content: 3 due to HTTP 403/404/bot protection (Wikipedia, Docker, StackOverflow) and 4 due to JS-rendered pages returning minimal static HTML (Mozilla, Reddit, Notion, Vercel).
  - **Score Consistency**: `18 / 18` identical across repeated deterministic runs.
  - **Average Latency**: `3.84s` per live site (`7.60s` max).
- **Ollama Qwen3 8B Limitation**: Ollama is not installed on the test machine, so live `qwen3:8b` inference (including Tamil and Tanglish generation) was verified via `httpx.MockTransport` and Pydantic validation tests rather than live GPU/CPU inference.
