/** Read PDF/image files in the browser, using embedded text first and OCR when needed. */

import { createWorker } from "tesseract.js";
import * as pdfjs from "pdfjs-dist";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

export type ProgressCallback = (message: string) => void;

const MAX_PAGES = 10;

/** Own one OCR worker per image and always release its resources afterwards. */
async function ocrCanvas(canvas: HTMLCanvasElement): Promise<string> {
  const worker = await createWorker("eng");
  try {
    const result = await worker.recognize(canvas);
    return result.data.text;
  } finally {
    await worker.terminate();
  }
}

/** Return text for backend analysis while optionally producing a first-page preview. */
export async function readInvoiceText(
  file: File,
  onProgress: ProgressCallback,
  onPdfPreview?: (url: string) => void,
): Promise<string> {
  if (file.type.startsWith("image/")) {
    onProgress("Reading image with OCR…");
    const image = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare the image for OCR.");
    context.drawImage(image, 0, 0);
    // Release the decoded bitmap as soon as its pixels have been copied to the canvas.
    image.close();
    return ocrCanvas(canvas);
  }

  onProgress("Reading PDF…");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pdfDocument = await pdfjs.getDocument({ data: bytes }).promise;
  if (pdfDocument.numPages > MAX_PAGES) {
    // PDF.js owns worker/document resources even when the page limit rejects the file.
    await pdfDocument.destroy();
    throw new Error(`This demo supports PDFs up to ${MAX_PAGES} pages.`);
  }

  const workerPromise = { current: null as Awaited<ReturnType<typeof createWorker>> | null };
  const pageTexts: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
      onProgress(`Reading PDF page ${pageNumber} of ${pdfDocument.numPages}…`);
      const page = await pdfDocument.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const extracted = textContent.items
        .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
        .join("")
        .trim();

      // Text-rich pages need no OCR; scanned or nearly blank pages do.
      // Render page one even when it has text so the reviewer can compare source and fields.
      if (extracted.length >= 40 && pageNumber !== 1) {
        pageTexts.push(extracted);
        continue;
      }

      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare a PDF page for OCR.");
      await page.render({ canvasContext: context, viewport }).promise;
      if (pageNumber === 1) onPdfPreview?.(canvas.toDataURL("image/png"));
      if (extracted.length >= 40) {
        pageTexts.push(extracted);
        continue;
      }

      onProgress(`Scanning PDF page ${pageNumber} with OCR…`);
      // Reuse one OCR worker across scanned pages; creating one per page is expensive.
      if (!workerPromise.current) workerPromise.current = await createWorker("eng");
      const result = await workerPromise.current.recognize(canvas);
      pageTexts.push(result.data.text);
    }
  } finally {
    if (workerPromise.current) await workerPromise.current.terminate();
    await pdfDocument.destroy();
  }

  return pageTexts.join("\n\n");
}
