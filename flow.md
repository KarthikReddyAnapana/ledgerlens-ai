# LedgerLens AI: System Design and Request Flow

This document describes the **current prototype**, not a completed production system.
For setup instructions, see [README.md](./README.md).

## 1. High-level design

LedgerLens helps a user extract and review invoice data. The browser reads the
document, the FastAPI backend can ask Gemini to structure the extracted text,
and the user checks or edits the results. A simple assistant can answer limited
questions about the invoice currently supplied by the browser.

```mermaid
flowchart LR
    User[User] --> UI[React and TypeScript UI]
    UI --> Reader[Browser PDF.js and Tesseract.js]
    Reader --> UI
    UI -->|Invoice text or assistant question| API[Python FastAPI]
    API -->|Assistant request| AssistantSvc[Read-only assistant service]
    MCPClient[External MCP client] -->|stdio| MCP[Local LedgerLens MCP server]
    MCP -->|Validated caller-supplied context| AssistantSvc
    AssistantSvc -->|Deterministic response| MCP
    MCP -->|stdio tool result| MCPClient
    API -->|Optional invoice extraction| Gemini[Gemini API]
    Gemini -->|Structured response| API
    API -->|Document Q&A| Ollama[Local Ollama models]
    API -->|Optional hosted Q&A and embeddings| Gemini
    API -->|Per-request vectors| Chroma[In-memory Chroma]
    API -->|JSON response| UI
    UI -->|Reviewed JSON export| User
```

The original PDF or image is read in the browser; it is **not uploaded to
FastAPI**. Extracted text is sent to FastAPI and, when a provider call is made,
to Gemini. Tesseract worker and language assets may also need to be downloaded
for OCR.

There is currently no persistent business database, user login, tenant isolation, payment
integration, or durable server-side invoice storage. The reconciliation screen
is a placeholder. Do not treat this prototype as ready for real financial
operations or upload confidential invoices without approval.

## 2. System-level design

| Component | Responsibility | Main files |
|---|---|---|
| React UI | Navigation, upload, review, validation display, assistant chat and JSON export | [App.tsx](./frontend/src/App.tsx) |
| Browser document reader | Extract PDF text; render and OCR image-only pages and images | [document.ts](./frontend/src/lib/document.ts) |
| Shared invoice logic | Zod response schema, basic fallback parser, arithmetic and session duplicate checks | [invoice.ts](./shared/invoice.ts) |
| FastAPI routes | Validate requests and dispatch extraction or assistant work | [main.py](./backend/app/main.py), [schemas.py](./backend/app/schemas.py) |
| Extraction service | Limits and cache, Gemini request, evidence checks and response validation | [extraction.py](./backend/app/services/extraction.py) |
| Assistant service | Keyword routing and read-only responses using client-supplied context | [assistant.py](./backend/app/services/assistant.py) |
| Local MCP server | Expose read-only invoice tools to a local MCP client over stdio | [mcp_server.py](./backend/app/mcp_server.py), [.vscode/mcp.json](./.vscode/mcp.json) |
| Document RAG service | LangGraph retrieval and generation, local Ollama or opt-in hosted Gemini, and ephemeral Chroma vectors | [rag.py](./backend/app/services/rag.py) |
| Local development proxy | Forwards `/api` requests from Vite to FastAPI on port 8000 | [vite.config.ts](./frontend/vite.config.ts) |

### Data and lifetime

- **React state:** the current invoice, review edits, flags, previously seen
  vendor/invoice-number pairs and assistant messages are kept in the current
  page's memory. A page reload resets this state.
- **Browser session storage:** successful AI extraction results are cached by
  a hash of the extracted text. Session storage can survive a reload in the
  same tab, but is not a permanent invoice register.
- **Browser local storage:** the selected light or dark theme is saved locally.
- **FastAPI process memory:** validated extraction results and request counters
  are held in memory. They are not shared across instances and reset when the
  process restarts.
- **Local document Q&A:** the browser sends current document text with each
  question. A temporary in-memory Chroma collection is deleted after retrieval;
  document history and vectors are not durable or tenant-isolated.
- **Hosted document Q&A:** when explicitly enabled and selected, Gemini receives
  the document chunks, question and retrieved excerpts. The browser requires
  acknowledgement before sending a hosted document request.
- **Export:** the browser creates a downloadable JSON review record. It is not
  saved to a server and does not approve or initiate a payment.

The frontend uses JavaScript numbers and the backend schemas use Python floats
for amounts. These are not a production-grade decimal-money design.

## 3. Invoice request: client to response

The following describes the **local FastAPI path**. The client does not send
the original document as a multipart upload.

```mermaid
sequenceDiagram
    actor User
    participant UI as React browser
    participant Reader as PDF.js / Tesseract.js
    participant Proxy as Vite dev proxy
    participant API as FastAPI
    participant LLM as Gemini API

    User->>UI: Select a PDF or image
    UI->>Reader: Read file locally
    Reader-->>UI: Extracted text and PDF preview
    UI->>UI: Check length and browser session cache
    alt Cached AI result
        UI->>UI: Reuse validated cached extraction
    else No cached result
        UI->>Proxy: POST /api/v1/extract with JSON text
        Proxy->>API: Forward to localhost:8000
        API->>API: Validate text and check process cache
        alt Server cache miss and provider configured
            API->>API: Check process-local request limits
            API->>LLM: Send extracted text and requested JSON schema
            LLM-->>API: Provider response
            API->>API: Check evidence and validate invoice schema
        end
        API-->>UI: Invoice JSON or error
        UI->>UI: Validate response or use limited fallback
    end
    UI->>UI: Run basic checks and show editable fields
    User->>UI: Review, correct and optionally export JSON
```

### Step-by-step

1. **Select and validate.** The browser accepts PDF, JPEG, PNG and WebP files up
   to 10 MB. PDFs are limited to 10 pages. Sample-data and manual-entry
   actions do not invoke document reading or Gemini.
2. **Read the document locally.** For a PDF, PDF.js reads each page's text. A
   page with fewer than 40 extracted characters is rendered and passed to
   English Tesseract OCR; the first page is also rendered for preview. Images
   are passed through Tesseract OCR. The page texts are combined.
3. **Check the text and session cache.** Fewer than 20 non-whitespace
   characters or more than 30,000 characters stops the flow with an error.
   Otherwise the browser hashes the text and checks session storage for a
   previously validated AI result.
4. **Send the request.** On a cache miss the browser sends JSON to
   `POST /api/v1/extract`; locally Vite proxies this to FastAPI. The browser
   applies a 35-second request timeout.

   ```json
   {
     "text": "Supplier: Example Supplies\nInvoice number: EX-10482\nTotal 238.80 GBP"
   }
   ```

5. **Validate and process on the server.** Pydantic checks that `text` is
   20–30,000 characters. The default local setting returns 503 so the browser
   uses its basic parser. If `AI_PROVIDER=gemini` is explicitly enabled, the
   extraction service checks a process-local cache, configuration and limits.
   On a cache miss it sends
   the text, extraction instructions and a response schema to Gemini. The
   provider request has a 25-second HTTP timeout; a network request error may be
   retried once. The request asks the model not to invent missing values, but
   that instruction is not a guarantee.
6. **Check and return the result.** The service parses the returned JSON,
   checks whether the evidence for vendor, invoice number and dates occurs in
   the source text, and sets a field's confidence to zero if it does not.
   Pydantic validates the invoice shape. A matching excerpt does **not** prove
   that the extracted value is correct. The validated result is cached in the
   server process and returned as JSON.
7. **Validate and review in the browser.** Zod validates the response. The UI
   caches successful AI results in session storage, shows the invoice and
   checks missing fields, confidence, dates, currency, line calculations,
   totals and duplicates within the current page session. The user can correct
   fields, add or remove lines, and confirm review; editing clears confirmation.

### Extraction response shape

The success response is an invoice object, not a payment or approval record:

```json
{
  "vendor": { "value": "Example Supplies", "confidence": 0.9, "evidence": "Supplier: Example Supplies" },
  "invoiceNumber": { "value": "EX-10482", "confidence": 0.9, "evidence": "Invoice number: EX-10482" },
  "invoiceDate": { "value": null, "confidence": 0, "evidence": "" },
  "dueDate": { "value": null, "confidence": 0, "evidence": "" },
  "lineItems": [],
  "subtotal": null,
  "tax": null,
  "total": 238.8,
  "currency": "GBP"
}
```

This is an illustrative response, not a guarantee of Gemini output or
extraction accuracy. Values can be missing and must be checked against the
original document.

### Errors and fallback

- FastAPI validation rejects malformed requests, normally with HTTP 422.
  Missing provider configuration maps to 503, quota or application limits to
  429, and several provider errors to 502.
- If the extraction request cannot be reached or times out, or returns HTTP
  429 or 5xx, the browser attempts deterministic extraction from the text it
  already read. It reports the fallback and asks for review.
- The fallback recognizes only limited labels, date and amount formats, and a
  specific line-item table header. It can leave fields blank or extract them
  incorrectly; unlabelled vendors are not inferred. Other HTTP 4xx errors and
  invalid successful responses are shown as errors rather than using fallback.
- A document-reading/OCR failure or insufficient text stops extraction; use a
  clearer document or manual entry. OCR may require network access to obtain
  its assets even when Gemini is not used.

## 4. Assistant request flow

1. The user asks a question in the Assistant screen. The browser sends
   `POST /api/v1/assistant/chat` with the message, current invoice, current
   flags, duplicate status and conversation history.
2. FastAPI validates the request. The backend checks a small list of
   disallowed phrases and chooses one read-only operation by keywords:
   financial summary, review of supplied flags, duplicate check, search or current invoice lookup.
3. The operation reads the **client-supplied** context, not a database or
   verified accounting system. It returns an answer, tool-call data and
   citation labels; the UI displays the answer and tool-call trace.
4. Payment records are unavailable, so the assistant reports outstanding
   balance as unknown. The backend receives history but does not use it to
   reason about previous turns.

This path uses deterministic keyword routing, **not an LLM-powered agent** or
robust prompt-injection protection. Its answers and duplicate checks cover only
the supplied session context.

### Local MCP tools

VS Code or another MCP client can launch the LedgerLens MCP server as a local
stdio subprocess. The server exposes invoice summary, review, duplicate-status
and invoice-detail tools, validates supplied invoice data with Pydantic, and
reuses the deterministic assistant service. It has no network listener, does
not read files or modify records, and makes no Gemini or Ollama calls. An MCP
client may still use its own model and consume that provider's quota.

The browser's current invoice exists only in page memory, so it is **not
automatically available** to the MCP process. The client must supply invoice
fields and review flags as tool arguments; duplicate status is likewise only
what the client explicitly supplies. This prototype does not provide a shared
invoice store or persistent duplicate register.

### Document Q&A

When the user selects document search, or asks a document-related question,
the browser sends the current extracted text, filename, question and selected
provider to `POST /api/v1/assistant/document`. The browser requires explicit
acknowledgement before sending a Gemini request, and the server must separately
enable hosted RAG. LangChain splits the text into overlapping chunks; embeddings
from the selected provider and a per-request, in-memory Chroma collection
retrieve up to three excerpts. A LangGraph workflow passes them to the selected
language model and returns the answer, excerpts and trace to the UI. The
collection is deleted after retrieval, and no document index is persisted.
The user must check the excerpts: answers and citations can be incorrect, and
document instructions can still influence the model. There is no model
training, autonomous agent, or multi-user tenant isolation.

## 5. Endpoints and deployment

| Endpoint | Implementation | Purpose |
|---|---|---|
| `GET /health` | FastAPI | Health response; call the backend directly in local development |
| `POST /api/v1/extract` | FastAPI | Extract invoice fields from submitted text |
| `POST /api/extract` | FastAPI alias | Compatibility extraction path |
| `POST /api/v1/assistant/chat` | FastAPI | Keyword-routed assistant response |
| `POST /api/v1/assistant/document` | FastAPI | Local or opt-in hosted retrieval-augmented document Q&A |

Locally, the React/Vite server proxies `/api` to `http://localhost:8000`.
The Vercel configuration builds the frontend, but the current frontend calls
the `/api/v1` FastAPI routes. Deploying Vercel alone does **not** wire those
routes or provide the assistant. A separately
hosted FastAPI backend and appropriate routing are needed; a public deployment
has not been verified.

`GEMINI_API_KEY` stays in the backend environment, not frontend code. The
configured daily and per-minute limits are process-local request counters,
not durable account-wide spending controls or guarantees of free-tier usage.
Provider retries can make more than one HTTP call for an extraction attempt.

## 6. What remains for a production design

The handoff's full system would need authenticated users and tenant isolation,
durable document and invoice storage, a database and migrations, real bank
import and reconciliation, trustworthy payment balances, an authorized
evidence-backed agent, stronger financial data types, monitoring and durable
cost controls, plus security, integration and deployment validation. These are
not represented as implemented in the diagrams above.
