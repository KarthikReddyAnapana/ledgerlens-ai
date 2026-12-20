# Verification log

Historical checks below include the former TypeScript/Vercel extraction adapter,
which has since been removed. They do not verify the current FastAPI deployment.

Verified locally on 2026-12-14 using Node.js 22.21.1. All documents and values used for browser testing were synthetic. No live Gemini success or public deployment is claimed.

## Executed checks

- 2026-12-17 final agent and cleanup verification:
  - 26 TypeScript/Vitest tests passed.
  - 3 FastAPI/Pydantic pytest tests passed.
  - `npm run build` passed.
  - `npm audit --audit-level=high` found 0 vulnerabilities.
  - The LedgerLens Assistant endpoint is live at `/api/v1/assistant/chat`.
  - Assistant summary testing returned the 238.8 GBP invoice total from the backend read-only tool.
  - Prompt-injection action testing refuses unauthorized instructions without running a tool.
  - Generated Python cache folders were removed.

- 2026-12-16 full local verification:
  - 25 TypeScript/Vitest tests passed.
  - 1 FastAPI/Pydantic pytest passed.
  - `npm run build` passed.
  - `npm audit --audit-level=high` found 0 vulnerabilities.
  - FastAPI `/health` returned HTTP 200.
  - Vite root returned HTTP 200.
  - Vite proxy returned the configured missing-key HTTP 503 response for `/api/v1/extract`.
  - Browser smoke testing loaded the overview, navigation, invoice workspace, and synthetic sample fields.
  - The PDF upload path rendered the source preview and entered the extraction fallback correctly when no Gemini key was configured.
  - The legacy `@vercel/node` dependency was removed.
  - Remaining cleanup keeps synthetic PDFs, test generator, OCR assets, and verification documentation because they are used by tests, demos, or evidence.

- 2026-12-14 public Vercel verification: `GEMINI_API_KEY` and `GEMINI_MODEL` are configured as Production secrets. The public app completed live Gemini extraction for both synthetic PDFs. The correct PDF returned `NS-10482`, 74.00 and 125.00 line amounts, and 238.80 total with no flags. The incorrect PDF returned a blank invoice number, 90.00 first-line amount, 199.00 subtotal, 39.80 tax, and 300.00 total; it reported the missing invoice number, quantity mismatch, total mismatch, and line-subtotal mismatch.
- 2026-12-14 deployed-function check: the first Vercel production deployment loaded correctly, but `/api/extract` failed with `ERR_MODULE_NOT_FOUND` for the extensionless backend import under Node.js 26. The serverless imports now use explicit `.js` extensions, and `npm test` plus `npm run build` pass again. The corrected deployment still requires live redeployment verification.
- Live local Gemini verification on 2026-12-14: the configured `gemini-3.5-flash-lite` model successfully processed both synthetic PDFs through the actual browser upload, PDF.js extraction, and `/api/extract` flow. No provider or Zod schema error occurred. The deliberately incorrect PDF preserved the blank invoice number, 90.00 first-line amount, 199.00 subtotal, 39.80 tax, and 300.00 total; LedgerCheck reported the missing invoice number, first-line quantity calculation mismatch, subtotal-plus-tax mismatch, and line-item subtotal mismatch. The correct PDF was uploaded in a fresh page session and preserved `NS-10482`, line amounts 74.00 and 125.00, subtotal 199.00, tax 39.80, and total 238.80 with no automated flags.
- Subsequent Gemini configuration check: the supplied key was stored only in the Git-ignored server environment. A model metadata request returned HTTP 200. Generation with the former `gemini-2.5-flash` default returned Google's HTTP 404 message that this model is no longer available to new users, recommending `gemini-3.5-flash-lite`. The replacement's metadata returned HTTP 200 with `generateContent` support. Defaults were updated and all 25 regression tests passed again. The earlier entry predates the live extraction recorded above. Rotate the key shared in chat before public deployment.
- `npm install` initially failed with a registry `ECONNRESET`; retrying `npm install --no-audit --no-fund --fetch-retries=3` completed successfully.
- `npm run build`: passed TypeScript checks and generated `frontend/dist`. Final initial JavaScript bundle is about 250 KB before compression; OCR is a separate lazy-loaded chunk. Dependency annotation warnings from Zod are non-fatal.
- `npm test`: 25 tests passed (9 invoice checks and 16 mocked API checks).
- Standalone runtime validation: build, tests, and local HTTP startup all passed. Replay using the eval plan at `.tsupgrader/runtime-validation/eval-plan.json`; machine-readable results are in `.tsupgrader/runtime-validation/standalone-result.json`. The plan uses HTTP startup coverage, not a recorded Playwright regression suite.
- Editor diagnostics: no errors after implementation.

## Browser checks performed

| Check | Observed result |
| --- | --- |
| Sample loading | Populates fields and clearly identifies sample-only data. |
| Correct line amount from 74 to 80 | Quantity calculation and subtotal mismatch flags appear. |
| Review confirmation followed by edit | Checkbox resets to unchecked. |
| Export after correction | JSON contains amount 80, outstanding flags, edited field, sample source, clerk confirmation, and `paymentApproved: false`. |
| Load same supplier/invoice again | Session duplicate warning appears. |
| Manual entry; add/remove line | Blank form opens and line controls work. |
| Synthetic PNG invoice | Actual Tesseract OCR completes, local image preview appears, and backend returns the expected missing-key error. |
| Synthetic digital PDF | Actual PDF.js output includes `NS-10482` and `238.80`; extracted text was inspected before the API call. |
| Synthetic scanned PDF | Actual PDF rendering and OCR read supplier, invoice number, dates, line items, tax, and total; captured text includes `NS-10482` and `238.80`. |
| Digital PDF plus mocked AI success | The complete upload/extraction result screen renders the expected supplier and fields. This is not a live Gemini test. |
| Real local API | GET returns 405, short input returns 400, valid synthetic text with no configured key returns 503 and a useful error. |
| Responsive sizing | No page-level horizontal overflow at widths 320, 390, 768, and 1440. Line items scroll inside their own region. Desktop and mobile screenshots inspected. |
| PDF preview and repeated retry | After replacing the native PDF iframe, a scanned PDF produced a nonblank 918x1188 first-page image. Two additional OCR retries and a subsequent page reload/sample load completed successfully. No native iframe remained. |

During testing, the integrated browser crashed on a scanned-PDF retry and again while reloading a tab containing the native PDF iframe. The iframe was replaced with an image rendered by PDF.js, reusing the OCR page canvas. After that change, three consecutive scanned-PDF runs and reload succeeded in a fresh tab. This supports the preview hypothesis but does not establish stability on all browsers or low-memory devices.

## Automated coverage

The former TypeScript adapter tests mocked the provider and covered method/input validation, missing credentials, valid structured data, unmatched evidence, 429/500 responses, empty/malformed JSON, schema rejection, network failure, and the 25-second timeout. Those adapter tests were removed with the adapter. Invoice tests additionally cover independent manual-entry records, invalid dates/currency format, missing tax, incomplete lines, and quantity calculations.

| Case | Synthetic invoice / condition | Expected result | Automated check |
| --- | --- | --- | --- |
| 1. Clean digital invoice | Northstar Office Supplies, `NS-10482`; subtotal 199.00, tax 39.80, total 238.80 | No automated flags; clerk still verifies the source | `passes a complete invoice whose totals add up` |
| 2. Incorrect total | Same fields, but total is 250.00 | Flag subtotal + tax mismatch | `flags totals that do not reconcile` |
| 3. Missing invoice number and total | Invoice number and total are absent | Flag both missing fields for human review | `flags missing critical fields` |
| 4. Repeated invoice in session | Same vendor and invoice number with different case/whitespace | Warn about a session duplicate | `flags a duplicate vendor and invoice number within the supplied session history` |
| 5. Same number, different vendor | Invoice number matches Case 1 but supplier differs | Do not flag as duplicate | `does not treat a matching invoice number from another vendor as a duplicate` |
| 6. Line-item mismatch | Subtotal 199.00 but line items sum to 10.00 | Flag line items not matching subtotal | `flags line items that do not match the subtotal` |

## Manual runs still required

- Configure a private Gemini key with available free quota. Run one valid and one deliberately ambiguous invoice through the live endpoint and compare every field and evidence excerpt to the originals.
- Deploy the repository root to Vercel Hobby, repeat upload-to-export on the deployed URL, and verify reviewer access.
- Exercise larger documents and sustained OCR use on ordinary desktop/mobile browsers; investigate any reproducible memory or stability failure beyond the three local runs already checked.
- Evaluate representative approved/anonymized invoices, not just the clean synthetic fixtures, and record actual model/OCR mistakes. Synthetic success is not an accuracy benchmark.
- Add authentication, durable duplicate history, an approved data-processing arrangement, retention controls, and a real approval audit trail before handling actual supplier invoices.
