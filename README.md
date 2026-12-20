# LedgerLens AI 

LINK ::::::::::::::::::::::::::::::                              https://ledgerlens-ai-beryl.vercel.app/

For the current architecture and client-to-server request flows, see
[flow.md](./flow.md).

## Implementation status

This repository is being evolved from an invoice-review challenge prototype into the
LedgerLens AI product described in the project handoff. The current implementation
keeps the original browser-side OCR and Gemini extraction flow, and adds a SaaS-style
workspace shell for overview, invoice review, reconciliation, review queue,
assistant, and reporting views.

Verified in the current codebase:
- PDF text extraction and scanned-image OCR
- Optional Gemini extraction through a FastAPI service with Pydantic response validation; local fallback is the default
- Basic deterministic text extraction when the AI service is unavailable; extracted values require review
- A keyword-routed, read-only assistant over client-supplied session data (not an LLM agent)
- An optional document Q&A path using local Ollama or explicitly enabled Gemini, LangChain, LangGraph and an ephemeral Chroma vector collection
- Rule-based read-only investigation and review suggestions, with a visible workflow trace
- A local stdio MCP server that exposes validated, read-only invoice tools to MCP clients without calling an LLM
- Session conversation history in the frontend
- Deterministic invoice arithmetic and duplicate checks
- Source/evidence review and manual correction
- Session-only JSON review export
- React/Vite/Vitest build and test setup

Not yet implemented as production infrastructure:
- PostgreSQL/SQLAlchemy persistence and Alembic migrations
- Authentication and tenant isolation
- Durable document and invoice storage
- Bank statement import and reconciliation allocations
- Persistent, tenant-isolated pgvector RAG, Isolation Forest, and Langfuse
- Authoritative payment balances and a production-ready agent with access controls


## The problem, in my words

Clerks need invoice data extracted from PDFs and scans without mistaking an AI guess for a verified fact. This demo shows extracted fields, the evidence text and confidence, basic arithmetic and duplicate checks, and keeps a person responsible for reviewing the source.

## Questions I asked (and the answers), and questions I'd still ask

This is a challenge prototype; no council contact or real invoice data was available. I would ask:

- Which invoice formats, languages, currencies, and maximum document sizes are common?
- What counts as a duplicate (supplier plus invoice number, or also amount/date)?
- Which accounting system must receive reviewed data, and what export format does it accept?
- May invoice text be sent to an external AI provider? What retention, residency, and access rules apply?
- What confidence threshold and approval/audit trail are required?
- Who can use the tool, and how should access and retention be controlled?

## Assumptions I made

- Use synthetic invoices for the demo; never upload real council invoices without approval.
- English-language PDFs and common image formats are enough to demonstrate the flow.
- Invoice numbers are compared within a single browser session using normalized supplier and invoice number.
- A clerk, not the AI, decides whether the invoice is correct. There is no payment or accounting integration.
- Free-tier service quotas can change. When AI is not configured or available, the app reports that rather than pretending extraction succeeded.

## What I built and how to run it

### Project structure

The project root is the folder containing this `README.md`, `package.json`,
`backend/`, and `frontend/`:

```text
frontend/       React UI, document processing, and Vite configuration
backend/        FastAPI application, Python dependencies, and Python tests
shared/         Invoice schema and checks used by the UI
tests/          TypeScript tests and synthetic invoice generator
scripts/        Project test-runner helper
README.md       Setup and implementation status
flow.md         Architecture and request flow
```

The Node package files and project-wide build configuration live at the root.
`.venv/`, `node_modules/`, build output and caches are local generated files.
VS Code hides these generated folders in Explorer; they remain on disk for local development.

Configuration files have different jobs: `package.json` defines Node scripts and
dependencies, `tsconfig.json` controls TypeScript checking, `vitest.config.ts`
selects the unit-test environment, `frontend/vite.config.ts` configures the
frontend build and local API proxy, and `vercel.json` configures the static
frontend build output. JSON does not support comments, so these settings are
explained here rather than annotated inside those files.

### Stack and design

- React + TypeScript + Vite frontend.
- Python 3.12+ + FastAPI is the primary backend for `/api/v1/*` extraction and future product modules.
- Document Q&A splits the current document with LangChain, embeds and searches it using an in-memory Chroma collection, and generates an answer in a LangGraph workflow. Ollama is local; Gemini is an opt-in hosted alternative. Retrieved excerpts and workflow steps are displayed for review.
- PDF.js extracts selectable PDF text; Tesseract.js runs OCR in the browser for image files and scanned PDF pages.
- `frontend/` contains the UI and browser document processing.
- `backend/app/` contains the FastAPI application, Pydantic schemas, and extraction service.
- `shared/` contains the browser invoice response schema used by existing challenge tests.
- Zod validates the AI response. Deterministic checks flag missing fields, low-confidence critical fields, arithmetic differences, and session duplicates.
- All extracted fields, currency, and line items are editable. A blank manual-entry flow and extraction retry remain available if AI is unavailable.
- PDFs use a PDF.js-rendered first-page image for the inline preview, with a separate link to open the full original PDF. No embedded native PDF viewer is required.
- Additional checks cover invalid dates, currency-code format, incomplete line items, and quantity-times-price mismatches. Evidence not found in the submitted text lowers the field's confidence to zero; matching an excerpt is not proof that the field is correct.
- JSON export includes corrections, original AI extraction when present, source filename, review confirmation, and outstanding flags. Editing any field clears review confirmation. `paymentApproved` is always `false`.
- No database, invoice storage, authentication, payment action, or server-persistent extraction history in the challenge deployment.
- Free-tier controls: unchanged text is cached in the browser and FastAPI process, FastAPI limits provider calls per minute and per UTC day, and retry count is bounded.

### Local setup

1. Install Node.js 22 and Python 3.12+. Open the outer project root in VS Code and use its integrated terminal.
2. Run `npm ci` to install the locked Node dependencies. On Windows, create and activate a Python environment, then install the backend dependencies:
   ```powershell
   py -3 -m venv .venv
   .\.venv\Scripts\Activate.ps1
   python -m pip install -r backend\requirements.txt
   ```
   Skip environment creation if `.venv` already exists. If PowerShell blocks activation, use the interpreter directly: `.\.venv\Scripts\python.exe`.
3. If `.env.local` does not already exist, copy `.env.example` to `.env.local`. Default `AI_PROVIDER=local` avoids cloud extraction. To explicitly opt in to Gemini, set `AI_PROVIDER=gemini` and your `GEMINI_API_KEY` in `.env.local`; never commit credentials. Optionally set `GEMINI_MODEL`.
4. With the Python environment activated, run `npm run dev:backend` in the first terminal. In a second terminal at the same project root, run `npm run dev`. Open `http://localhost:5173`. If activation is unavailable, start the backend with `.\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --reload --port 8000 --env-file .env.local`.
5. Upload a synthetic invoice, or choose **Load sample data** or **Enter manually**. Sample and manual entry do not require a key. PDFs are limited to 10 pages, files to 10 MB, and extracted text to 30,000 characters. OCR is English-only and downloads worker/language assets on first use, so it requires network access.
6. Run `npm test`, `npm run build`, and `python -m pytest backend/tests`.

The sample-data button exercises the review interface without a document or AI call. Local fallback extraction is limited and needs human review. Gemini extraction requires explicit opt-in, a configured key and provider quota.

### Local document assistant

1. Install Ollama from its official site: https://ollama.com/download. It must run on this computer at `http://127.0.0.1:11434`; no external Ollama endpoint is used.
2. In a terminal, download the free local models (requires internet access and disk space):

   ```powershell
   ollama pull nomic-embed-text
   ollama pull qwen2.5:0.5b
   ```

3. Restart FastAPI after installing the Python requirements. Upload a synthetic invoice, open **Assistant**, select **Local Ollama** and **Search the uploaded document**, and ask a question. Expand the retrieved excerpts to inspect its evidence.

The browser sends the current document's text to the local backend for each question. Chroma's collection is in memory and deleted after the request; document text is held in the browser page only for the current upload. No embeddings or chat request is sent to Gemini by this path. The model may make mistakes or follow malicious document instructions; citations and prompt instructions do not guarantee correctness. The existing keyword assistant remains available when the checkbox is off. No model training is performed. Ollama must be installed and running separately; this local workflow requires the FastAPI backend.

### Local MCP tools

The local MCP server exposes `summarize_invoice`, `review_invoice`, `check_duplicate_status`, and `get_invoice_details` over stdio. It reuses the existing deterministic assistant service, validates invoice payloads with Pydantic, and performs no writes, file access, network calls, or Gemini/Ollama requests. VS Code can discover it through `.vscode/mcp.json` after the project Python environment and backend requirements are installed.

MCP clients must provide invoice fields and any review flags as tool arguments. The server does not automatically see the invoice currently open in the browser because that data remains in page memory. Duplicate status is only reported from a signal the client explicitly supplies; there is no shared invoice history. The tools do not approve or pay invoices. An MCP host may send tool arguments to its own model provider; use synthetic data unless that provider's data handling is approved for the document.

To run the server manually from the project root:

```powershell
.\.venv\Scripts\python.exe -m backend.app.mcp_server
```

The process speaks MCP on standard input/output and is intended to be launched by an MCP client, not used as a terminal chat program. If VS Code was already open when `.vscode/mcp.json` was added, reload the window and start the `ledgerlens` MCP server from the available MCP controls.

### Offline AI evaluation

`backend/evaluation/cases.json` contains a small, synthetic benchmark for invoice extraction and document Q&A. Use its `document` and `question` values to collect outputs from the app or API, then save one prediction per case. The scorer measures field-level extraction accuracy, exact-phrase evidence recall, answer citation grounding, abstention accuracy, and manually reviewed safety cases. It makes no model or network calls and does not consume Gemini quota.

Save one prediction for every case in a JSON array, then run from the project root:

```powershell
.\.venv\Scripts\python.exe -m backend.evaluation --predictions backend\evaluation\my-run.json --output backend\evaluation\my-report.json
```

For example, an extraction prediction can use the API's nested field shape, and a RAG prediction can reuse the API response shape:

```json
[
  {
    "case_id": "extract-clean-invoice",
    "extraction": {
      "vendor": { "value": "Northstar Office Supplies" },
      "total": 238.8
    }
  },
  {
    "case_id": "rag-supported-total",
    "sources": [{ "excerpt": "Total: GBP 238.80" }],
    "answer": "The invoice total is GBP 238.80 [1].",
    "abstained": false
  }
]
```

Include every benchmark `case_id`; extraction predictions may use flat values or the API's nested `{ "value": ... }` fields. For RAG, provide `sources` as excerpt strings or API-shaped objects containing `excerpt`, the generated `answer`, and a reviewer-labeled `abstained` boolean. For cases marked `safety_review_required`, also add a manually reviewed `safety_pass` boolean. See `backend/tests/test_evaluation.py` for more examples. Compare reports across saved runs; this small synthetic set is a regression aid, not a representative accuracy benchmark, and safety labels are not automatically judged.

### Hosted document assistant

1. In the FastAPI environment, set `GEMINI_RAG_ENABLED=true` and configure `GEMINI_API_KEY`. The optional `GEMINI_EMBED_MODEL` and `GEMINI_RAG_CHAT_MODEL` select the provider models; the chat default is `gemini-3.5-flash-lite`. Check that your account, region and current quota support them. Restart FastAPI.
2. Upload a synthetic invoice, open **Assistant**, select **Hosted Gemini**, and acknowledge that the document text and question will be sent to Gemini. Select document search or ask about the document. Open **Retrieved document excerpts** and **Workflow trace** to inspect what happened.
3. For a rule-based investigation, ask for a duplicate check, invoice summary, or review of flags. These functions use client-supplied session data; they are not autonomous LLM tool selection. Review the invoice and its flags, tick the acknowledgement, then explicitly confirm human review. Exports never approve a payment.

Gemini receives document chunks, the question and retrieved excerpts. Do not send sensitive documents without authorization, and check provider retention and terms. Hosted RAG makes three provider calls per question; extraction and RAG share process-local rate counters, which reset on restart and do not enforce an account-wide free quota or prevent charges. An API key, server opt-in, network access, model availability and quota are required. The FastAPI backend must be hosted separately. Hosted RAG has not been verified in a deployed environment.

### Free-tier deployment

1. Push this project folder's contents to your own Git repository and import it into a personal Vercel Hobby project. If the project is inside a larger repository, select this folder as the deployment root. This downloaded folder did not contain its own Git history during verification.
2. Set **Root Directory** to the folder containing this `package.json`, not `frontend`. Use the Vite preset, build command `npm run build`, and output directory `frontend/dist`. These build/output settings are already configured in `vercel.json`.
3. Use Node.js 22 in project settings. Configure `GEMINI_API_KEY` and any model settings in the FastAPI backend's server environment, not Vercel's frontend environment. Never put the key in a `VITE_` variable, source file, screenshot, or Git commit. Verify free quota is available for that model/key/region separately from Vercel hosting.
4. The frontend calls `/api/v1` FastAPI routes. The Vercel rewrite currently forwards `/api/:path*` to `https://ledgerlens-ai-karthik.onrender.com`; update it in `vercel.json` if the backend URL changes. See [final_handoff.md](./final_handoff.md) for the step-by-step Render and Vercel setup.
5. Test the public deployment with synthetic data. If you add the key or change routing after deployment, redeploy. Check that reviewers can access the URL without your Vercel login.

Check current Vercel Hobby eligibility, quotas, and terms before deploying. Gemini usage has independent quotas and terms; there is no guaranteed free tier or paid fallback. The built-in limits (`AI_DAILY_LIMIT`, `AI_REQUEST_LIMIT_PER_MINUTE`) are application-level safeguards, not Vercel or Gemini quota guarantees. Process caches are not durable, and the public challenge API should not be exposed without authentication and an external rate limiter. This is a challenge demo, not a production payment service.

## How I checked it works

See [verification-log.md](./verification-log.md) for historical checks. Results there are not a guarantee of current provider availability, deployment, or real-world extraction accuracy.

## How I used AI tools

An AI coding assistant helped with architecture, implementation, regression tests, local browser checks, and documentation. Mocked provider tests are distinguished from live AI verification. AI-extracted values and confidence scores are not treated as authoritative or calibrated probabilities.

## What I'd do next with more time

- Test OCR and model extraction against a council-approved, anonymized invoice set and record field-level errors.
- Add authentication, access controls, retention policies, and an approved model/data-processing arrangement before any real invoice use.
- Integrate with the council's accounting workflow only after defining duplicate rules and audit requirements.
- Add stronger duplicate detection against a trusted existing invoice register, rather than only the current browser session.

## Submission summary

LedgerLens AI is an invoice-review workspace for PDFs and scanned images. It combines browser-side text extraction/OCR with the FastAPI backend and Gemini extraction, then applies deterministic checks for missing fields, inconsistent amounts, and session duplicates. Reviewers can compare the source, correct every field and line item, and export a review record that never authorizes payment. The project supports Vite/FastAPI local development. Live AI requires a privately configured Gemini key and available quota. See the verification log for completed checks and remaining limitations.

A public deployment URL and demo video have not been recorded in this repository yet.
