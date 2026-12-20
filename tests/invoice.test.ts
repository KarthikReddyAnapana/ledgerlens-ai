/** Test conservative invoice parsing, arithmetic checks and session duplicate rules. */

import { describe, expect, it } from "vitest";
import { auditInvoice, createEmptyInvoice, extractInvoiceFromText, InvoiceExtractionSchema, SAMPLE_INVOICE } from "../shared/invoice";

describe("auditInvoice", () => {
  it("extracts labelled vendors and rows only from a recognized line-item table", () => {
    const extracted = extractInvoiceFromText(
      "Supplier: Northstar Office Supplies\nDescription Qty Unit price Amount\nRecycled paper, box of 5 4 18.50 74.00\nBlack toner cartridge 2 62.50 125.00\nSubtotal 199.00\nTotal 238.80 GBP",
    );
    expect(extracted.vendor.value).toBe("Northstar Office Supplies");
    expect(extracted.lineItems).toEqual([
      { description: "Recycled paper, box of 5", quantity: 4, unitPrice: 18.5, amount: 74 },
      { description: "Black toner cartridge", quantity: 2, unitPrice: 62.5, amount: 125 },
    ]);
  });

  it("does not guess unlabelled vendors or rows without a recognized table", () => {
    const extracted = extractInvoiceFromText("Buyer Company\nPaper 4 18.50 74.00\nTotal 74.00 GBP");
    expect(extracted.vendor.value).toBeNull();
    expect(extracted.lineItems).toEqual([]);
  });

  it("extracts deterministic fields from OCR text when Gemini is unavailable", () => {
    const extracted = extractInvoiceFromText(
      "Northstar Office Supplies\nInvoice No. NS-10482\nInvoice date: 18 Nov 2026\nPayment due: 18 Dec 2026\nSubtotal 199.00\nTax 39.80\nTotal 238.80 GBP",
    );
    expect(extracted.invoiceNumber.value).toBe("NS-10482");
    expect(extracted.invoiceDate.value).toBe("2026-11-18");
    expect(extracted.dueDate.value).toBe("2026-12-18");
    expect(extracted.subtotal).toBe(199);
    expect(extracted.tax).toBe(39.8);
    expect(extracted.total).toBe(238.8);
    expect(extracted.currency).toBe("GBP");
  });
  it("creates independent blank invoices that remain flagged for review", () => {
    const first = createEmptyInvoice();
    const second = createEmptyInvoice();
    first.vendor.value = "Manual supplier";
    expect(second.vendor.value).toBeNull();
    expect(InvoiceExtractionSchema.safeParse(second).success).toBe(true);
    expect(auditInvoice(second).flags.length).toBeGreaterThan(0);
  });

  it("flags invalid dates, currency, and missing amounts", () => {
    const result = auditInvoice({
      ...SAMPLE_INVOICE,
      invoiceDate: { ...SAMPLE_INVOICE.invoiceDate, value: "2026-02-30" },
      currency: "", tax: null,
    });
    expect(result.flags).toContain("Invoice date is not a valid YYYY-MM-DD date.");
    expect(result.flags).toContain("Currency is missing or invalid; use a three-letter currency code.");
    expect(result.flags).toContain("Tax is missing; check the original document.");
  });

  it("flags incorrect quantity calculations and incomplete line items", () => {
    const result = auditInvoice({ ...SAMPLE_INVOICE, lineItems: [
      { description: "Paper", quantity: 2, unitPrice: 10, amount: 30 },
      { description: "", quantity: null, unitPrice: null, amount: null },
    ] });
    expect(result.flags).toContain("Line 1: quantity times unit price does not match the amount.");
    expect(result.flags).toContain("Line 2 is missing a description or amount.");
  });

  it("passes a complete invoice whose totals add up", () => {
    expect(auditInvoice(SAMPLE_INVOICE).flags).toEqual([]);
  });

  it("flags totals that do not reconcile", () => {
    const result = auditInvoice({ ...SAMPLE_INVOICE, total: 250 });
    expect(result.flags).toContain("Subtotal plus tax does not match the invoice total.");
  });

  it("flags missing critical fields", () => {
    const result = auditInvoice({
      ...SAMPLE_INVOICE,
      invoiceNumber: { value: null, confidence: 0, evidence: "" },
      total: null,
    });
    expect(result.flags).toContain("Invoice number is missing; check the original document.");
    expect(result.flags).toContain("Total is missing; check the original document.");
  });

  it("flags a duplicate vendor and invoice number within the supplied session history", () => {
    const result = auditInvoice(SAMPLE_INVOICE, [
      { vendor: " NORTHSTAR OFFICE SUPPLIES ", invoiceNumber: "ns-10482" },
    ]);
    expect(result.duplicate).toBe(true);
    expect(result.flags).toContain(
      "This vendor and invoice number were already reviewed in this session.",
    );
  });

  it("does not treat a matching invoice number from another vendor as a duplicate", () => {
    const result = auditInvoice(SAMPLE_INVOICE, [
      { vendor: "Different Supplier", invoiceNumber: "NS-10482" },
    ]);
    expect(result.duplicate).toBe(false);
  });

  it("flags line items that do not match the subtotal", () => {
    const result = auditInvoice({
      ...SAMPLE_INVOICE,
      lineItems: [{ description: "Paper", quantity: 1, unitPrice: 10, amount: 10 }],
    });
    expect(result.flags).toContain("Line item amounts do not add up to the subtotal.");
  });
});
