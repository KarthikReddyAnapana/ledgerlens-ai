/** Shared invoice types, conservative text parsing and deterministic review checks. */

import { z } from "zod";

export const ExtractedFieldSchema = z.object({
  value: z.string().nullable(),
  confidence: z.number().min(0).max(1),
  evidence: z.string(),
});

export const LineItemSchema = z.object({
  description: z.string(),
  quantity: z.number().nullable(),
  unitPrice: z.number().nullable(),
  amount: z.number().nullable(),
});

export const InvoiceExtractionSchema = z.object({
  vendor: ExtractedFieldSchema,
  invoiceNumber: ExtractedFieldSchema,
  invoiceDate: ExtractedFieldSchema,
  dueDate: ExtractedFieldSchema,
  lineItems: z.array(LineItemSchema),
  subtotal: z.number().nullable(),
  tax: z.number().nullable(),
  total: z.number().nullable(),
  currency: z.string().nullable(),
});

export type InvoiceExtraction = z.infer<typeof InvoiceExtractionSchema>;

/** Build a fresh editable record; each field factory avoids shared mutable state. */
export function createEmptyInvoice(): InvoiceExtraction {
  const field = () => ({ value: null, confidence: 0, evidence: "" });
  return {
    vendor: field(), invoiceNumber: field(), invoiceDate: field(), dueDate: field(),
    lineItems: [], subtotal: null, tax: null, total: null, currency: null,
  };
}

/** Mark fallback-parser values as uncertain so the UI asks for human verification. */
function field(value: string | null, evidence: string = "") {
  return { value, confidence: value ? 0.55 : 0, evidence };
}

/** Return the first labelled match and retain its exact snippet for evidence display. */
function findFirst(text: string, patterns: RegExp[]): { value: string | null; evidence: string } {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]?.trim()) {
      const evidence = match[0].trim();
      return { value: match[1].trim(), evidence };
    }
  }
  return { value: null, evidence: "" };
}

/** Normalize supported unambiguous date forms; leave unknown formats for review. */
function normalizeInvoiceDate(value: string | null): string | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;

  const slashParts = value.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
  if (slashParts) {
    // This prototype interprets slash dates as day/month/year; confirm locale before production use.
    const day = slashParts[1].padStart(2, "0");
    const month = slashParts[2].padStart(2, "0");
    const year = slashParts[3].length === 2 ? `20${slashParts[3]}` : slashParts[3];
    return `${year}-${month}-${day}`;
  }

  const monthParts = value.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (monthParts) {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const monthIndex = months.indexOf(monthParts[2].slice(0, 3).toLowerCase());
    if (monthIndex >= 0) {
      return `${monthParts[3]}-${String(monthIndex + 1).padStart(2, "0")}-${monthParts[1].padStart(2, "0")}`;
    }
  }
  return value;
}

/** Extract only recognized labels/tables as a no-provider fallback, not an AI result. */
export function extractInvoiceFromText(text: string): InvoiceExtraction {
  const normalized = text.replace(/\r/g, "").replace(/[ \t]+/g, " ").trim();

  const vendor = findFirst(normalized, [
    /(?:vendor|supplier)[ \t]*[:\-][ \t]*([A-Za-z][A-Za-z0-9 &.',_-]{2,80})/i,
  ]);
  const invoiceNumber = findFirst(normalized, [
    /(?:invoice\s*(?:number|no\.?|#)|inv\s*(?:no\.?|#))\s*[:\-]?\s*([A-Z0-9][A-Z0-9./_-]{2,40})/i,
  ]);
  const invoiceDate = findFirst(normalized, [
    /(?:invoice\s*date|dated)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|[0-9]{1,2}\s+[A-Za-z]+\s+\d{4})/i,
  ]);
  const dueDate = findFirst(normalized, [
    /(?:due\s*date|payment\s*due)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|[0-9]{1,2}\s+[A-Za-z]+\s+\d{4})/i,
  ]);

  const amount = (label: string): number | null => {
    /** Read one labelled amount without treating arbitrary numbers as totals. */
    const pattern = new RegExp(`${label}\\s*[:\-]?\\s*(?:[A-Z]{3}\\s*)?([0-9][0-9,]*\\.?[0-9]*)`, "i");
    const match = normalized.match(pattern);
    if (!match) return null;
    const parsed = Number(match[1].replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  };

  const currencyMatch = normalized.match(/\b(GBP|USD|EUR|INR)\b/i);
  const currency = currencyMatch ? currencyMatch[1].toUpperCase() : null;

  const lines = normalized.split("\n").map((line) => line.trim());
  const header = lines.findIndex((line) => /^description\s+qty\s+unit\s*price\s+amount$/i.test(line));
  const lineItems: InvoiceExtraction["lineItems"] = [];
  if (header >= 0) {
    for (const line of lines.slice(header + 1)) {
      if (!line) continue;
      const match = line.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
      // Stop at the first non-row because subsequent footer totals are not line items.
      if (!match) break;
      lineItems.push({
        description: match[1].trim(),
        quantity: Number(match[2]),
        unitPrice: Number(match[3]),
        amount: Number(match[4]),
      });
    }
  }

  return {
    vendor: field(vendor.value, vendor.evidence),
    invoiceNumber: field(invoiceNumber.value, invoiceNumber.evidence),
    invoiceDate: field(normalizeInvoiceDate(invoiceDate.value), invoiceDate.evidence),
    dueDate: field(normalizeInvoiceDate(dueDate.value), dueDate.evidence),
    lineItems,
    subtotal: amount("(?:sub.?total|net\\s+amount)"),
    tax: amount("(?:tax|gst|vat|cgst|sgst|igst)"),
    total: amount("(?:grand\\s+total|invoice\\s+total|\\btotal)"),
    currency,
  };
}

export interface InvoiceAudit {
  flags: string[];
  duplicate: boolean;
}

/** Normalize identity fields so spacing and letter case do not hide duplicates. */
function normalizedKey(value: string | null): string {
  return value?.trim().toLocaleLowerCase().replace(/\s+/g, " ") ?? "";
}

/** Flag missing/uncertain data and arithmetic issues; never decide payment status. */
export function auditInvoice(
  invoice: InvoiceExtraction,
  previouslySeen: Array<{ vendor: string; invoiceNumber: string }> = [],
): InvoiceAudit {
  const flags: string[] = [];

  const requiredFields: Array<[string, InvoiceExtraction["vendor"]]> = [
    ["Vendor", invoice.vendor],
    ["Invoice number", invoice.invoiceNumber],
    ["Invoice date", invoice.invoiceDate],
  ];

  for (const [label, field] of requiredFields) {
    if (!field.value?.trim()) {
      flags.push(`${label} is missing; check the original document.`);
    } else if (field.confidence < 0.65) {
      // This threshold is a demo review heuristic, not a calibrated probability.
      flags.push(`${label} has low extraction confidence; verify it.`);
    }
  }

  for (const [label, amount] of [
    ["Subtotal", invoice.subtotal], ["Tax", invoice.tax], ["Total", invoice.total],
  ] as const) {
    if (amount === null) flags.push(`${label} is missing; check the original document.`);
  }

  if (!invoice.currency || !/^[A-Z]{3}$/.test(invoice.currency)) {
    flags.push("Currency is missing or invalid; use a three-letter currency code.");
  }

  for (const [label, field] of [["Invoice date", invoice.invoiceDate], ["Due date", invoice.dueDate]] as const) {
    if (field.value) {
      const date = new Date(`${field.value}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(field.value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== field.value) {
        flags.push(`${label} is not a valid YYYY-MM-DD date.`);
      }
    }
  }

  if (invoice.lineItems.length === 0) {
    flags.push("No line items were found; check the original document.");
  }
  invoice.lineItems.forEach((item, index) => {
    if (!item.description.trim() || item.amount === null) {
      flags.push(`Line ${index + 1} is missing a description or amount.`);
    }
    // A two-cent tolerance avoids flagging ordinary decimal rounding differences.
    if (item.quantity !== null && item.unitPrice !== null && item.amount !== null &&
      Math.abs(item.quantity * item.unitPrice - item.amount) > 0.02) {
      flags.push(`Line ${index + 1}: quantity times unit price does not match the amount.`);
    }
  });

  if (
    invoice.subtotal !== null &&
    invoice.tax !== null &&
    invoice.total !== null &&
    Math.abs(invoice.subtotal + invoice.tax - invoice.total) > 0.02
  ) {
    flags.push("Subtotal plus tax does not match the invoice total.");
  }

  const lineAmounts = invoice.lineItems.map((item) => item.amount);
  if (
    invoice.subtotal !== null &&
    lineAmounts.length > 0 &&
    lineAmounts.every((amount): amount is number => amount !== null) &&
    Math.abs(lineAmounts.reduce((sum, amount) => sum + amount, 0) - invoice.subtotal) > 0.02
  ) {
    flags.push("Line item amounts do not add up to the subtotal.");
  }

  const vendor = normalizedKey(invoice.vendor.value);
  const invoiceNumber = normalizedKey(invoice.invoiceNumber.value);
  const duplicate =
    vendor.length > 0 &&
    invoiceNumber.length > 0 &&
    previouslySeen.some(
      (seen) =>
        normalizedKey(seen.vendor) === vendor &&
        normalizedKey(seen.invoiceNumber) === invoiceNumber,
    );

  if (duplicate) {
    // Duplicate detection intentionally covers records remembered in this browser session only.
    flags.push("This vendor and invoice number were already reviewed in this session.");
  }

  return { flags, duplicate };
}

export const SAMPLE_INVOICE: InvoiceExtraction = {
  // Synthetic values let users explore review features without uploading a real invoice.
  vendor: { value: "Northstar Office Supplies", confidence: 0.98, evidence: "Northstar Office Supplies" },
  invoiceNumber: { value: "NS-10482", confidence: 0.97, evidence: "Invoice No. NS-10482" },
  invoiceDate: { value: "2026-11-18", confidence: 0.96, evidence: "Invoice date: 18 Nov 2026" },
  dueDate: { value: "2026-12-18", confidence: 0.95, evidence: "Payment due: 18 Dec 2026" },
  lineItems: [
    { description: "Recycled paper, box of 5", quantity: 4, unitPrice: 18.5, amount: 74 },
    { description: "Black toner cartridge", quantity: 2, unitPrice: 62.5, amount: 125 },
  ],
  subtotal: 199,
  tax: 39.8,
  total: 238.8,
  currency: "GBP",
};
