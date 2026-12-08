import { PDFDocument } from 'pdf-lib';
import { getDocumentProxy } from 'unpdf';
import { localOcr } from './ai.service.js';
import { openWithPasswords, renderPdfPage } from './document.service.js';

export type InvoicePages = { from: number; to: number };

export function invoicePageRanges(pages: string[]): InvoicePages[] {
  if (!pages.length) return [];
  const starts = [1];
  let priorInvoice: string | undefined;
  for (const [index, page] of pages.entries()) {
    const header = page.slice(0, 2500);
    const invoice = /(?:^|[\s|])(?:tax\s+)?invoice\s*(?:number|no\.?|#)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/-]{1,60})\b/i.exec(header)?.[1];
    const top = header.slice(0, 600);
    const newInvoice = /\b(?:tax invoice|commercial invoice|invoice|payment receipt)\b/i.test(top);
    const firstPage = /\bpage\s*1\s*(?:of|\/)\s*\d+\b/i.test(page);
    const key = invoice?.toUpperCase();
    if (index > 0 && newInvoice && ((key && priorInvoice && priorInvoice !== key) || (!key && firstPage))) starts.push(index + 1);
    if (key && newInvoice) priorInvoice = key;
  }
  return starts.map((from, i) => ({ from, to: (starts[i + 1] ?? pages.length + 1) - 1 }));
}

export const MAX_SCANNED_INVOICE_PAGES = 12;

export async function readScannedInvoices(bytes: Buffer, passwords: string[], signal: AbortSignal) {
  const pdf = await openWithPasswords(
    password => getDocumentProxy(new Uint8Array(bytes), { password, verbosity: 0 }), passwords,
  );
  if (!pdf) return undefined;
  try {
    if (pdf.numPages > MAX_SCANNED_INVOICE_PAGES) return undefined;
    const pages: string[] = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      signal.throwIfAborted();
      const image = await renderPdfPage(pdf, page);
      pages.push(await localOcr(Buffer.from(image.split(',', 2)[1], 'base64'), signal));
    }
    return pages;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** Keep a page range independent from the rest of its source document. */
export async function sliceInvoicePdf(bytes: Buffer, ranges: InvoicePages[], passwords: string[], signal: AbortSignal) {
  const source = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const copies: Buffer[] = [];
  if (!source.isEncrypted) {
    for (const { from, to } of ranges) {
      signal.throwIfAborted();
      const output = await PDFDocument.create({ updateMetadata: false });
      const pages = await output.copyPages(source, Array.from({ length: to - from + 1 }, (_, i) => from + i - 1));
      pages.forEach(page => output.addPage(page));
      copies.push(Buffer.from(await output.save()));
    }
    return copies;
  }
  const unlocked = await openWithPasswords(
    password => getDocumentProxy(new Uint8Array(bytes), { password, verbosity: 0 }), passwords,
  );
  if (!unlocked) throw new Error('A password is required to split this PDF.');
  try {
    for (const { from, to } of ranges) {
      const output = await PDFDocument.create({ updateMetadata: false });
      for (let pageNumber = from; pageNumber <= to; pageNumber++) {
        signal.throwIfAborted();
        const image = await renderPdfPage(unlocked, pageNumber);
        const pixels = await output.embedPng(Buffer.from(image.split(',', 2)[1], 'base64'));
        const { width, height } = (await unlocked.getPage(pageNumber)).getViewport({ scale: 1 });
        const page = output.addPage([width, height]);
        page.drawImage(pixels, { x: 0, y: 0, width, height });
      }
      copies.push(Buffer.from(await output.save()));
    }
    return copies;
  } finally {
    await unlocked.loadingTask.destroy();
  }
}
