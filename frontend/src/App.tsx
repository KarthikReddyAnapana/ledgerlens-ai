/** Main LedgerLens workspace: document intake, invoice review, assistant and exports. */

import { useEffect, useMemo, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import {
  auditInvoice,
  createEmptyInvoice,
  extractInvoiceFromText,
  InvoiceExtractionSchema,
  SAMPLE_INVOICE,
} from "../../shared/invoice";
import type { InvoiceExtraction } from "../../shared/invoice";
import { getGreeting } from "./lib/greeting";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

/** Format amounts consistently and fall back when a currency code is invalid. */
function money(value: number | null, currency: string | null): string {
  if (value === null) return "Not found";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currency || "GBP",
    }).format(value);
  } catch {
    // Keep an invalid currency code from hiding an otherwise useful numeric value.
    return `${currency || ""} ${value.toFixed(2)}`.trim();
  }
}

/** Own session-only state and render the currently selected workspace module. */
function App() {
  type ModuleName = "Overview" | "Invoices" | "Reconciliation" | "Review" | "Assistant" | "Reports";
  // Invoice and assistant data intentionally live in page memory, not a server database.
  const [activeModule, setActiveModule] = useState<ModuleName>("Overview");
  const [greeting, setGreeting] = useState(() => getGreeting(new Date()));
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("ledgerlens-theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  const [invoice, setInvoice] = useState<InvoiceExtraction | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [seen, setSeen] = useState<Array<{ vendor: string; invoiceNumber: string }>>([]);
  const [previewUrl, setPreviewUrl] = useState("");
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState("");
  const [verified, setVerified] = useState(false);
  const [reviewAcknowledged, setReviewAcknowledged] = useState(false);
  const [editedFields, setEditedFields] = useState<string[]>([]);
  const [originalInvoice, setOriginalInvoice] = useState<InvoiceExtraction | null>(null);
  const [source, setSource] = useState<"sample" | "manual" | "ai" | "ocr">("manual");
  const [documentText, setDocumentText] = useState("");
  const [assistantQuestion, setAssistantQuestion] = useState("");
  const [documentMode, setDocumentMode] = useState(false);
  const [documentProvider, setDocumentProvider] = useState<"local" | "gemini">("local");
  const [cloudConsent, setCloudConsent] = useState(false);
  const [assistantMessages, setAssistantMessages] = useState<Array<{
    role: "user" | "assistant";
    text: string;
    sources?: Array<{ label: string; excerpt: string }>;
    trace?: string[];
  }>>([]);
  const [assistantBusy, setAssistantBusy] = useState(false);

  useEffect(() => {
    // Align updates to the next minute rather than polling every second.
    let timer: number;
    /** Schedule the next greeting update at the next minute boundary. */
    function updateGreeting() {
      setGreeting(getGreeting(new Date()));
      timer = window.setTimeout(updateGreeting, 60_000 - (Date.now() % 60_000));
    }
    updateGreeting();
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    // Persist the theme locally and synchronize the browser's native chrome color.
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("ledgerlens-theme", theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#101010" : "#f7f4df");
  }, [theme]);

  /** Any change invalidates a previous human confirmation for this invoice. */
  function markEdited(key: string) {
    setVerified(false);
    setReviewAcknowledged(false);
    setEditedFields((previous) => previous.includes(key) ? previous : [...previous, key]);
  }

  /** Clear verification and document evidence that belong to the previous record. */
  function resetReview() {
    setVerified(false);
    setReviewAcknowledged(false);
    setCloudConsent(false);
    setEditedFields([]);
    setOriginalInvoice(null);
    setDocumentText("");
  }

  /** Start a blank invoice without implying that AI extraction has occurred. */
  function startManual() {
    if (invoice) remember(invoice);
    resetReview();
    setSource("manual");
    setInvoice(createEmptyInvoice());
    setError("");
    setNotice("Manual entry. No AI extraction was used for these fields.");
  }

  useEffect(() => {
    if (!file) {
      setPreviewUrl("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const audit = useMemo(
    () => (invoice ? auditInvoice(invoice, seen) : null),
    [invoice, seen],
  );
  const hasFlags = Boolean(audit?.flags.length);

  /** Track supplier/invoice pairs for duplicate checks in this page session only. */
  function remember(invoiceData: InvoiceExtraction) {
    const vendor = invoiceData.vendor.value?.trim();
    const invoiceNumber = invoiceData.invoiceNumber.value?.trim();
    if (vendor && invoiceNumber) {
      setSeen((previous) => [...previous, { vendor, invoiceNumber }]);
    }
  }

  /** Load synthetic example values without reading a file or calling an AI service. */
  function loadSample() {
    if (invoice) remember(invoice);
    resetReview();
    setSource("sample");
    setFile(null);
    setInvoice(SAMPLE_INVOICE);
    setError("");
    setNotice("Sample data only — no document or AI service was used.");
  }

  /** Validate the selected file before reading any document content. */
  async function handleUpload(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    // Clearing the input lets the user select the same file again to retry.
    event.target.value = "";
    if (!selected) return;
    if (!ACCEPTED_TYPES.includes(selected.type)) {
      setError("Choose a PDF, JPG, PNG, or WebP invoice.");
      return;
    }
    if (selected.size > MAX_FILE_BYTES) {
      setError("This demo supports files up to 10 MB.");
      return;
    }

    if (invoice) remember(invoice);
    setFile(selected);
    await processFile(selected);
  }

  /** Extract text locally, reuse a session cache, then call FastAPI or fallback safely. */
  async function processFile(selected: File) {
    setError("");
    setNotice("");
    setPdfPreviewUrl("");
    setInvoice(null);
    resetReview();
    setBusy(true);
    try {
      setProgress("Preparing document reader...");
      const { readInvoiceText } = await import("./lib/document");
      const text = await readInvoiceText(selected, setProgress, setPdfPreviewUrl);
      if (text.trim().length < 20) {
        throw new Error("Could not read enough text. Try a clearer scan or enter the fields manually.");
      }
      if (text.length > 30_000) throw new Error("This invoice contains too much text. Use a shorter document (30,000 characters maximum).");
      setDocumentText(text);

      const textHash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      // Cache by extracted content, not filename: identical text can reuse validated results.
      const cacheKey = `ledgerlens-extraction-${Array.from(new Uint8Array(textHash)).map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        // Validate cached browser data again; session storage is not a trusted source.
        const result = InvoiceExtractionSchema.safeParse(JSON.parse(cached));
        if (result.success) {
          setInvoice(result.data);
          setOriginalInvoice(result.data);
          setSource("ai");
          setNotice("Reused the cached extraction for this unchanged document. No additional AI call was made.");
          return;
        }
      }

      /** Keep the UI usable without presenting deterministic parsing as AI extraction. */
      function useFallback(reason: string) {
        const fallback = extractInvoiceFromText(text);
        setInvoice(fallback);
        setOriginalInvoice(fallback);
        setSource("ocr");
        setNotice(`AI extraction unavailable (${reason}). Basic text extraction was used; verify every field and line item.`);
      }

      setProgress("Sending extracted text for AI review…");
      let response: Response;
      try {
        response = await fetch("/api/v1/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal: AbortSignal.timeout(35_000),
        });
      } catch (caught) {
        if (!(caught instanceof TypeError) && !(caught instanceof DOMException && caught.name === "TimeoutError")) throw caught;
        // Only connectivity/timeouts get the local parser; unexpected failures remain visible.
        useFallback(caught instanceof DOMException ? "request timed out" : "service could not be reached");
        return;
      }
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          typeof body === "object" && body !== null
            ? ("error" in body && typeof body.error === "string"
                ? body.error
                : "detail" in body && typeof body.detail === "string"
                  ? body.detail
                  : "Invoice extraction failed.")
            : "Invoice extraction failed.";
        // Quota and server errors can use local parsing; client validation errors cannot.
        if (response.status === 429 || response.status >= 500) {
          useFallback(message);
          return;
        }
        throw new Error(message);
      }

      const result = InvoiceExtractionSchema.safeParse(body);
      if (!result.success) throw new Error("The extraction response was not in the expected format.");
      sessionStorage.setItem(cacheKey, JSON.stringify(result.data));
      setInvoice(result.data);
      setOriginalInvoice(result.data);
      setSource("ai");
      setNotice("Extraction complete. Check every field against the original before using it.");
    } catch (caught) {
      setError(caught instanceof DOMException && caught.name === "TimeoutError"
        ? "The extraction request timed out. Retry or use manual entry."
        : caught instanceof Error ? caught.message : "Could not process this invoice.");
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  /** Update a text field while retaining its confidence and original source evidence. */
  function updateField(
    key: "vendor" | "invoiceNumber" | "invoiceDate" | "dueDate",
    value: string,
  ) {
    markEdited(key);
    setInvoice((current) =>
      current
        ? { ...current, [key]: { ...current[key], value: value || null } }
        : current,
    );
  }

  /** Parse editable money fields while rejecting non-finite numeric input. */
  function updateAmount(key: "subtotal" | "tax" | "total", value: string) {
    const amount = value.trim() === "" ? null : Number(value);
    if (amount !== null && !Number.isFinite(amount)) return;
    markEdited(key);
    setInvoice((current) => (current ? { ...current, [key]: amount } : current));
  }

  /** Update one line item immutably so rendering and audit checks receive new state. */
  function updateLine(index: number, key: "description" | "quantity" | "unitPrice" | "amount", value: string) {
    const updated = key === "description" ? value : value.trim() === "" ? null : Number(value);
    if (typeof updated === "number" && !Number.isFinite(updated)) return;
    markEdited(`lineItems.${index}.${key}`);
    setInvoice((current) => current ? {
      ...current,
      lineItems: current.lineItems.map((item, position) => position === index ? { ...item, [key]: updated } : item),
    } : current);
  }

  /** Download a review snapshot; this operation never authorizes or initiates payment. */
  function exportJson() {
    if (!invoice) return;
    const output = {
      ...invoice,
      review: {
        automatedFlags: audit?.flags ?? [],
        clerkVerified: verified,
        source,
        sourceFile: file?.name ?? null,
        exportedAt: new Date().toISOString(),
        editedFields,
        originalExtraction: originalInvoice,
        // This export is a review record only; it cannot represent payment approval.
        paymentApproved: false,
        note: "AI extraction is not payment approval.",
      },
    };
    const blob = new Blob([JSON.stringify(output, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(invoice.invoiceNumber.value || "invoice").replace(/[^a-zA-Z0-9._-]/g, "_")}-review.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** Route a workspace question or a document RAG request with explicit cloud consent. */
  async function askAssistant(event: FormEvent) {
    event.preventDefault();
    const question = assistantQuestion.trim();
    if (!question || assistantBusy) return;
    const usesDocument = documentMode || (
      Boolean(documentText) &&
      /\b(document|excerpt|source text)\b/i.test(question) &&
      !/\b(review|duplicate|flags|issues|mismatch)\b/i.test(question)
    );
    // Hosted document text is blocked unless both document search and per-request consent are present.
    if (usesDocument && (!documentText || (documentProvider === "gemini" && !cloudConsent))) {
      setAssistantMessages((messages) => [...messages, {
        role: "assistant",
        text: !documentText ? "Upload a document before searching it." : "Confirm the Gemini data-sharing notice before sending document text.",
      }]);
      return;
    }

    setAssistantBusy(true);
    setAssistantMessages((messages) => [...messages, { role: "user", text: question }]);
    setAssistantQuestion("");
    try {
      const response = await fetch(usesDocument ? "/api/v1/assistant/document" : "/api/v1/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(usesDocument ? {
          // Document RAG receives the current extracted text, never the original file bytes.
          question,
          text: documentText,
          filename: file?.name ?? "Current document",
          provider: documentProvider,
        } : {
          // The workspace assistant only sees the client-supplied current-session snapshot.
          message: question,
          context: {
            invoice,
            flags: audit?.flags ?? [],
            duplicate: audit?.duplicate ?? null,
          },
          history: assistantMessages.map((message) => message.text),
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        const detail = typeof body === "object" && body !== null && "detail" in body && typeof body.detail === "string"
          ? body.detail : "The assistant could not answer this request.";
        throw new Error(detail);
      }
      if (
        typeof body !== "object" ||
        body === null ||
        !("answer" in body) ||
        typeof body.answer !== "string"
      ) {
        throw new Error("The assistant returned an invalid response.");
      }
      const answer = body.answer;
      const sources = "sources" in body && Array.isArray(body.sources)
        ? body.sources.filter((item): item is { label: string; excerpt: string } =>
          typeof item === "object" && item !== null &&
          typeof item.label === "string" && typeof item.excerpt === "string")
        : undefined;
      const trace = "trace" in body && Array.isArray(body.trace)
        ? body.trace.filter((item): item is string => typeof item === "string")
        : "tool_calls" in body && Array.isArray(body.tool_calls)
          ? body.tool_calls.filter((item): item is { tool: string; result: unknown } =>
            typeof item === "object" && item !== null && typeof item.tool === "string" && "result" in item)
            .map((item) => `${item.tool}: ${JSON.stringify(item.result)}`)
          : undefined;
      setAssistantMessages((messages) => [...messages, { role: "assistant", text: answer, sources, trace }]);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "The assistant is unavailable.";
      setAssistantMessages((messages) => [...messages, { role: "assistant", text: message }]);
    } finally {
      setAssistantBusy(false);
    }
  }

  const moduleCopy: Record<ModuleName, { eyebrow: string; title: string; copy: string }> = {
    Overview: { eyebrow: "FINANCE OPERATIONS", title: greeting, copy: "Monitor invoice and payment activity across your workspace." },
    Invoices: { eyebrow: "INVOICE INTAKE", title: "Invoice review", copy: "Extract invoice data, check the numbers, and keep a person in control." },
    Reconciliation: { eyebrow: "BANK OPERATIONS", title: "Reconciliation centre", copy: "Bank import and payment matching are not available yet." },
    Review: { eyebrow: "CONTROL QUEUE", title: "Human review", copy: "Resolve extraction, duplicate, and reconciliation decisions." },
    Assistant: { eyebrow: "INVESTIGATION", title: "Financial assistant", copy: "Ask grounded questions about the records currently in this workspace." },
    Reports: { eyebrow: "REPORTING", title: "Reports and exports", copy: "Generate evidence-backed summaries from the current session." },
  };
  const module = moduleCopy[activeModule];
  const duplicateCount = audit?.duplicate ? 1 : 0;
  const exceptionCount = audit?.flags.length ?? 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="LedgerLens AI home">
          <span className="brand-mark">I</span>
          <span>ledgerlens <b>AI</b></span>
        </a>
        <nav className="module-nav" aria-label="Primary modules">
          {(["Overview", "Invoices", "Reconciliation", "Review", "Assistant", "Reports"] as ModuleName[]).map((item) => (
            <button
              key={item}
              type="button"
              className={activeModule === item ? "module-tab active" : "module-tab"}
              onClick={() => setActiveModule(item)}
            >
              {item}
            </button>
          ))}
        </nav>
        <div className="topbar-actions">
          <span className="topbar-note"><span className="status-dot" /> Demo workspace</span>
          <button
            type="button"
            className="theme-toggle"
            aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
            title={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
            onClick={() => setTheme((current) => current === "light" ? "dark" : "light")}
          >
            <span className="theme-icon" aria-hidden="true">{theme === "light" ? "☀" : "☾"}</span>
            <span>{theme === "light" ? "Light" : "Dark"}</span>
          </button>
        </div>
      </header>

      <main className="main-content">
        <section className="intro">
          <p className="eyebrow">{module.eyebrow}</p>
          <h1>{module.title}</h1>
          <p className="intro-copy">{module.copy}</p>
        </section>

        {activeModule === "Overview" && (
          <section className="overview-grid" aria-label="Financial overview">
            <article className="metric-card"><p>Total invoice value</p><strong>{money(invoice?.total ?? null, invoice?.currency ?? null)}</strong><span>{invoice ? "1 current record" : "No records loaded"}</span></article>
            <article className="metric-card"><p>Outstanding</p><strong>Unknown</strong><span>Payment records unavailable</span></article>
            <article className="metric-card"><p>Potential duplicates</p><strong>{duplicateCount}</strong><span>{duplicateCount ? "Review required" : "No duplicate detected"}</span></article>
            <article className="metric-card"><p>Automated exceptions</p><strong>{exceptionCount}</strong><span>{exceptionCount ? "Evidence and source available" : "No automated flags"}</span></article>
            <section className="card activity-card">
              <div className="section-heading"><div><p className="step-label">RECENT ACTIVITY</p><h2>Workspace records</h2></div></div>
              {invoice ? (
                <div className="activity-row"><span className="activity-icon">INV</span><div><strong>{invoice.vendor.value || "Unknown vendor"}</strong><p>{invoice.invoiceNumber.value || "Invoice number not found"} · {invoice.invoiceDate.value || "Date not found"}</p></div><span className={hasFlags ? "status-badge review" : "status-badge"}>{hasFlags ? "NEEDS REVIEW" : "READY"}</span></div>
              ) : (
                <div className="empty-compact">Load or upload an invoice to begin.</div>
              )}
            </section>
          </section>
        )}

        {activeModule === "Assistant" && (
          <section className="card assistant-card" aria-label="Financial assistant">
            <div className="section-heading"><div><p className="step-label">GROUNDED WORKSPACE ANSWER</p><h2>Ask about this record</h2></div></div>
            <div className="assistant-answer" role="log" aria-live="polite">
              {assistantMessages.length === 0 && (
                <p>{invoice ? "Ask for the invoice summary, a duplicate check, or evidence behind the current record." : "Load an invoice first. The assistant will only use records from the current workspace."}</p>
              )}
              {assistantMessages.map((message, index) => (
                <div key={`${message.role}-${index}`} className={`assistant-message ${message.role}`}>
                  <p><strong>{message.role === "user" ? "You" : "LedgerLens"}:</strong> {message.text}</p>
                  {message.sources && message.sources.length > 0 && (
                    <details>
                      <summary>Retrieved document excerpts</summary>
                      {message.sources.map((item, position) => (
                        <p key={`${item.label}-${position}`}><strong>[{position + 1}] {item.label}:</strong> {item.excerpt}</p>
                      ))}
                    </details>
                  )}
                  {message.trace && message.trace.length > 0 && (
                    <details>
                      <summary>Workflow trace</summary>
                      <ol>{message.trace.map((step, position) => <li key={position}>{step}</li>)}</ol>
                    </details>
                  )}
                </div>
              ))}
              {assistantBusy && (
                <div className="assistant-message assistant assistant-pending" role="status">
                  <span className="spinner" aria-hidden="true" />
                  <span>LedgerLens is working on your answer...</span>
                </div>
              )}
            </div>
            <div className="assistant-options">
              <label className="assistant-checkbox">
                <input type="checkbox" checked={documentMode} onChange={(event) => setDocumentMode(event.target.checked)} />
                <span>Search the uploaded document for this question</span>
              </label>
              <label className="assistant-provider">
                <span>Document search provider</span>
                <select value={documentProvider} onChange={(event) => {
                  setDocumentProvider(event.target.value === "gemini" ? "gemini" : "local");
                  setCloudConsent(false);
                }}>
                  <option value="local">Local Ollama</option>
                  <option value="gemini">Hosted Gemini</option>
                </select>
              </label>
              {documentProvider === "gemini" && (
                <label className="assistant-checkbox">
                  <input type="checkbox" checked={cloudConsent} onChange={(event) => setCloudConsent(event.target.checked)} />
                  <span>I agree to send the document text and question to Gemini for document search.</span>
                </label>
              )}
            </div>
            <form className="assistant-form" onSubmit={askAssistant}>
              <input
                value={assistantQuestion}
                onChange={(event) => setAssistantQuestion(event.target.value)}
                placeholder="What is the outstanding amount?"
                aria-label="Ask the financial assistant"
                maxLength={2000}
                disabled={assistantBusy}
              />
              <button type="submit" className="export-button" disabled={assistantBusy || !assistantQuestion.trim() || (documentMode && !documentText)}>
                {assistantBusy ? "Investigating..." : "Ask"}
              </button>
            </form>
            <p className="assistant-caveat">Workspace tools use rule-based routing. Document questions can use the selected provider and session-only excerpts. Answers can be wrong; check the source. No payment actions are available.</p>
          </section>
        )}

        {activeModule === "Reports" && (
          <section className="reports-grid" aria-label="Reports">
            <article className="card report-card"><p className="step-label">INVOICE SUMMARY</p><h2>Invoice value</h2><strong>{money(invoice?.total ?? null, invoice?.currency ?? null)}</strong><button type="button" className="export-button" onClick={exportJson} disabled={!invoice}>Export review JSON</button></article>
            <article className="card report-card"><p className="step-label">CONTROL SUMMARY</p><h2>Human review</h2><strong>{verified ? "Verified" : "Not verified"}</strong><p>{exceptionCount} automated flag(s) · {duplicateCount} duplicate suggestion(s)</p></article>
          </section>
        )}

        {activeModule === "Reconciliation" && (
          <section className="card">
            <h2>Not available yet</h2>
            <p>Bank statement imports, payment matching, and allocations have not been implemented.</p>
          </section>
        )}

        {(["Invoices", "Review"].includes(activeModule)) && (
        <section className="workspace" aria-label="Invoice review workspace">
          <div className="left-column">
            <section className="card upload-card">
              <div className="section-heading">
                <div>
                  <p className="step-label">STEP 01</p>
                  <h2>Bring in an invoice</h2>
                </div>
                <span className="file-limit">PDF or image · 10 MB max</span>
              </div>
              <label className="dropzone" htmlFor="invoice-file">
                <span className="upload-icon" aria-hidden="true">↑</span>
                <span className="drop-title">{file ? file.name : "Choose a file to review"}</span>
                <span className="drop-hint">PDF, JPG, PNG or WebP</span>
                <span className="browse-button">Select invoice</span>
                <input
                  id="invoice-file"
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
                  onChange={handleUpload}
                  disabled={busy}
                />
              </label>
              <div className="upload-actions">
                <button className="text-button" type="button" onClick={loadSample} disabled={busy}>
                  Load sample data
                </button>
                <span>Files are processed in this session only.</span>
              </div>
              <div className="upload-actions">
                <button className="text-button" type="button" onClick={startManual} disabled={busy}>Enter manually</button>
                {file && <button className="text-button" type="button" onClick={() => processFile(file)} disabled={busy}>Retry extraction</button>}
              </div>
              {busy && (
                <div className="progress-message" role="status">
                  <span className="spinner" /> {progress}
                </div>
              )}
              {error && <div className="message error-message" role="alert">{error}</div>}
              {notice && <div className="message notice-message" role="status">{notice}</div>}
            </section>

            {previewUrl && file && (
              <section className="card document-card">
                <div className="section-heading">
                  <div>
                    <p className="step-label">SOURCE DOCUMENT</p>
                    <h2>{file.name}</h2>
                  </div>
                  <span className="source-tag">Local preview</span>
                </div>
                {file.type === "application/pdf" ? (
                  <>
                    {pdfPreviewUrl
                      ? <img src={pdfPreviewUrl} className="document-preview image-preview" alt="First page of invoice PDF" />
                      : <p className="no-items">PDF preview unavailable.</p>}
                    <a className="text-button" href={previewUrl} target="_blank" rel="noopener noreferrer">Open original PDF</a>
                  </>
                ) : (
                  <img className="document-preview image-preview" src={previewUrl} alt="Uploaded invoice" />
                )}
              </section>
            )}

            <section className="privacy-note">
              <span className="lock-icon" aria-hidden="true">◇</span>
              <p><strong>Demo privacy:</strong> OCR happens in your browser. Extracted text is sent to the configured AI provider for analysis. Don’t upload real supplier invoices without approval.</p>
            </section>
          </div>

          <div className="right-column">
            <section className="card result-card">
              <div className="section-heading result-heading">
                <div>
                  <p className="step-label">STEP 02</p>
                  <h2>Review extracted details</h2>
                </div>
                {invoice && (
                  <span className={`review-pill ${hasFlags ? "needs-review" : "checks-pass"}`}>
                    {hasFlags ? "Needs a closer look" : "No automated flags"}
                  </span>
                )}
              </div>

              {!invoice ? (
                <div className="empty-state">
                  <div className="empty-illustration" aria-hidden="true">
                    <span className="paper-line line-one" />
                    <span className="paper-line line-two" />
                    <span className="paper-line line-three" />
                    <span className="paper-check">✓</span>
                  </div>
                  <h3>Your review starts here</h3>
                  <p>Upload an invoice or load sample data to see extracted fields and checks.</p>
                </div>
              ) : (
                <>
                  {audit && (
                    <div className={`audit-summary ${hasFlags ? "audit-alert" : "audit-ok"}`}>
                      <strong>{hasFlags ? "Human review required" : "Automated checks passed"}</strong>
                      <p>
                        {hasFlags
                          ? "Resolve or verify the flags below against the source document."
                          : "No issues were detected by these basic checks. A clerk must still verify the invoice."}
                      </p>
                      {audit.flags.length > 0 && (
                        <ul>
                          {audit.flags.map((flag) => <li key={flag}>{flag}</li>)}
                        </ul>
                      )}
                    </div>
                  )}

                  <div className="field-grid">
                    <label className="field">
                      <span>Currency</span>
                      <input maxLength={3} placeholder="GBP" value={invoice.currency ?? ""} onChange={(event) => {
                        markEdited("currency");
                        const currency = event.target.value.toUpperCase().replace(/[^A-Z]/g, "");
                        setInvoice((current) => current ? { ...current, currency: currency || null } : current);
                      }} />
                    </label>
                    <label className="field">
                      <span>Vendor</span>
                      <input value={invoice.vendor.value ?? ""} onChange={(event) => updateField("vendor", event.target.value)} />
                      <small>{editedFields.includes("vendor") ? "Edited · " : ""}{invoice.vendor.confidence < 0.65 ? "Low confidence · " : ""}Original source: {invoice.vendor.evidence || "not provided"}</small>
                    </label>
                    <label className="field">
                      <span>Invoice number</span>
                      <input value={invoice.invoiceNumber.value ?? ""} onChange={(event) => updateField("invoiceNumber", event.target.value)} />
                      <small>{editedFields.includes("invoiceNumber") ? "Edited · " : ""}{invoice.invoiceNumber.confidence < 0.65 ? "Low confidence · " : ""}Original source: {invoice.invoiceNumber.evidence || "not provided"}</small>
                    </label>
                    <label className="field">
                      <span>Invoice date</span>
                      <input value={invoice.invoiceDate.value ?? ""} onChange={(event) => updateField("invoiceDate", event.target.value)} placeholder="YYYY-MM-DD" />
                      <small>Source: {invoice.invoiceDate.evidence || "not provided"}</small>
                    </label>
                    <label className="field">
                      <span>Due date</span>
                      <input value={invoice.dueDate.value ?? ""} onChange={(event) => updateField("dueDate", event.target.value)} placeholder="YYYY-MM-DD" />
                      <small>Source: {invoice.dueDate.evidence || "not provided"}</small>
                    </label>
                  </div>

                  <div className="line-items">
                    <div className="subheading">
                      <h3>Line items</h3>
                      <span>{invoice.lineItems.length} found</span>
                    </div>
                    {invoice.lineItems.length === 0 ? (
                      <p className="no-items">No line items were confidently extracted.</p>
                    ) : (
                      <div className="table-scroll">
                        <table>
                          <thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th><th><span className="sr-only">Actions</span></th></tr></thead>
                          <tbody>
                            {invoice.lineItems.map((item, index) => (
                              <tr key={index}>
                                <td><input aria-label={`Line ${index + 1} description`} value={item.description} onChange={(event) => updateLine(index, "description", event.target.value)} /></td>
                                <td><input aria-label={`Line ${index + 1} quantity`} type="number" step="any" value={item.quantity ?? ""} onChange={(event) => updateLine(index, "quantity", event.target.value)} /></td>
                                <td><input aria-label={`Line ${index + 1} unit price`} type="number" step="0.01" value={item.unitPrice ?? ""} onChange={(event) => updateLine(index, "unitPrice", event.target.value)} /></td>
                                <td><input aria-label={`Line ${index + 1} amount`} type="number" step="0.01" value={item.amount ?? ""} onChange={(event) => updateLine(index, "amount", event.target.value)} /></td>
                                <td><button className="text-button" type="button" title="Remove line" aria-label={`Remove line ${index + 1}`} onClick={() => {
                                  markEdited("lineItems");
                                  setInvoice((current) => current ? { ...current, lineItems: current.lineItems.filter((_, position) => position !== index) } : current);
                                }}>Remove</button></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <button className="text-button add-line" type="button" onClick={() => {
                      markEdited("lineItems");
                      setInvoice((current) => current ? { ...current, lineItems: [...current.lineItems, { description: "", quantity: null, unitPrice: null, amount: null }] } : current);
                    }}>Add line item</button>
                  </div>
                  <div className="totals">
                    <label>
                      <span>Subtotal</span>
                      <input type="number" step="0.01" value={invoice.subtotal ?? ""} onChange={(event) => updateAmount("subtotal", event.target.value)} />
                    </label>
                    <label>
                      <span>Tax</span>
                      <input type="number" step="0.01" value={invoice.tax ?? ""} onChange={(event) => updateAmount("tax", event.target.value)} />
                    </label>
                    <label className="total-field">
                      <span>Total <small>{invoice.currency || ""}</small></span>
                      <input type="number" step="0.01" value={invoice.total ?? ""} onChange={(event) => updateAmount("total", event.target.value)} />
                    </label>
                  </div>
                  <p className="review-total">Invoice total: {money(invoice.total, invoice.currency)}</p>
                  <label className="verification-control">
                    <input type="checkbox" checked={reviewAcknowledged} onChange={(event) => {
                      setReviewAcknowledged(event.target.checked);
                      setVerified(false);
                    }} />
                    <span>I checked the fields and any flags against the source document.</span>
                  </label>
                  <button className="text-button" type="button" disabled={!reviewAcknowledged || verified} onClick={() => setVerified(true)}>
                    {verified ? "Review confirmed" : "Confirm human review"}
                  </button>
                  <button className="export-button" type="button" onClick={exportJson}>
                    Export review record <span aria-hidden="true">↓</span>
                  </button>
                  <p className="approval-disclaimer">Export is a review record only. It does not approve or initiate payment.</p>
                </>
              )}
            </section>
          </div>
        </section>
        )}
        <footer className="page-footer">
          <span>LEDGERLENS AI · SYNTHETIC DEMO WORKSPACE</span>
          <span>Developed by Anapana Karthik Reddy</span>
          <span>AI extraction can be wrong. Always verify against the original.</span>
        </footer>
      </main>
    </div>
  );
}

export default App;
