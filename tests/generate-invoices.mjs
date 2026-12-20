/** Generate verified synthetic PDFs for repeatable upload/OCR demonstrations. */

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const directory = new URL("../frontend/public/test-invoices/", import.meta.url);

/** Escape PDF string delimiters so synthetic text stays valid in a PDF stream. */
function escapeText(value) {
  return String(value).replace(/[\\()]/g, "\\$&");
}

/** Assemble a minimal one-page PDF; the incorrect variant feeds review checks. */
function createInvoice(incorrect) {
  const commands = [];
  const text = (value, horizontal, vertical, size = 12) => {
    commands.push(`BT /F1 ${size} Tf ${horizontal} ${vertical} Td (${escapeText(value)}) Tj ET`);
  };
  text("NORTHSTAR OFFICE SUPPLIES", 50, 785, 20);
  text("SYNTHETIC TEST DOCUMENT - NOT PAYABLE", 50, 759, 10);
  text("INVOICE", 50, 706, 25);
  text(`Invoice number: ${incorrect ? "" : "NS-10482"}`, 50, 666);
  text("Invoice date: 18 Nov 2026", 50, 642);
  text("Payment due: 18 Dec 2026", 50, 618);
  text("Bill to: Example Borough Council", 50, 576);
  text("Currency: GBP", 50, 552);
  commands.push("0.75 G 50 522 m 545 522 l S 0 G");
  text("Description", 50, 500);
  text("Qty", 330, 500);
  text("Unit price", 386, 500);
  text("Amount", 490, 500);
  text("Recycled paper, box of 5", 50, 466);
  text("4", 330, 466);
  text("18.50", 400, 466);
  text(incorrect ? "90.00" : "74.00", 490, 466);
  text("Black toner cartridge", 50, 432);
  text("2", 330, 432);
  text("62.50", 400, 432);
  text("125.00", 490, 432);
  commands.push("0.75 G 50 410 m 545 410 l S 0 G");
  text("Subtotal", 350, 370);
  text("199.00", 490, 370);
  text("Tax", 350, 340);
  text("39.80", 490, 340);
  text("TOTAL GBP", 350, 298, 14);
  text(incorrect ? "300.00" : "238.80", 480, 298, 14);
  text("Prepared solely for application testing. No payment is due.", 50, 100, 10);

  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let document = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(document));
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(document);
  document += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(document);
}

await mkdir(directory, { recursive: true });
for (const incorrect of [true, false]) {
  const filename = incorrect ? "incorrect-invoice.pdf" : "correct-invoice.pdf";
  const bytes = createInvoice(incorrect);
  const document = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
  try {
    assert.equal(document.numPages, 1);
    const page = await document.getPage(1);
    const content = await page.getTextContent();
    const text = content.items.map((item) => "str" in item ? item.str : "").join(" ");
    assert.ok(text.includes("NORTHSTAR OFFICE SUPPLIES"));
    assert.ok(text.includes(incorrect ? "300.00" : "238.80"));
    assert.equal(text.includes("NS-10482"), !incorrect);
    await writeFile(new URL(filename, directory), bytes);
    console.log(`Created and PDF.js-verified: frontend/public/test-invoices/${filename}`);
  } finally {
    await document.destroy();
  }
}