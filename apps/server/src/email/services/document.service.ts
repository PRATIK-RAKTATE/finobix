import { read, utils } from 'xlsx';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy, renderPageAsImage } from 'unpdf';
import { htmlToPlainText } from './sanitize.service.js';

export type TextExtractionMethod = 'pdf_text' | 'pdf_vision' | 'image_vision' | 'docx' | 'html' | 'plain';

export type DocumentTextResult =
  | {
      ok: true;
      method: TextExtractionMethod;
      text: string;                  // full extracted text ('' when only images)
      pages: number;
      pageTexts?: string[];
      /** data:image/png;base64,... page images for vision when the PDF/image has no text layer (max 3) */
      images: string[];
    }
  | { ok: false; reason: 'needs_password' | 'unsupported' | 'empty' | 'error'; message: string };

export const MAX_EXTRACTED_CHARS = 200_000;
export const MIN_IMAGE_BYTES = 15 * 1024;
export const MIN_TEXT_CHARS_PER_PAGE = 40;
export const MAX_VISION_PAGES = 3;

export type DocumentKind = 'pdf' | 'image' | 'docx' | 'html' | 'plain' | 'spreadsheet' | 'unsupported';

type DocumentInput = { bytes: Buffer; mimeType: string; filename: string; passwords: string[]; explicitUpload?: boolean };
type PdfProxy = Awaited<ReturnType<typeof getDocumentProxy>>;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function fileExtension(filename: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(filename.trim());
  return match ? match[1].toLowerCase() : '';
}

export function detectDocumentKind(mimeType: string, filename: string, bytes?: Buffer): DocumentKind {
  const mime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const ext = fileExtension(filename);
  if (bytes && bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (mime === 'application/pdf' || mime === 'application/x-pdf' || ext === 'pdf') return 'pdf';
  if (/^image\/(png|jpe?g|webp|gif)$/.test(mime) || (ext in IMAGE_MIME_BY_EXT && !mime.startsWith('text/'))) return 'image';
  if (mime === DOCX_MIME || ext === 'docx') return 'docx';
  if (mime === 'text/html' || mime === 'application/xhtml+xml' || ext === 'html' || ext === 'htm') return 'html';
  if (['xlsx', 'xls', 'csv', 'tsv'].includes(ext)) return 'spreadsheet';
  if (mime === 'text/plain' || mime === 'text/csv' || ext === 'txt' || ext === 'csv') return 'plain';
  return 'unsupported';
}

export function imageMimeType(mimeType: string, filename: string): string {
  const mime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (mime === 'image/jpg') return 'image/jpeg';
  if (/^image\/(png|jpeg|webp|gif)$/.test(mime)) return mime;
  return IMAGE_MIME_BY_EXT[fileExtension(filename)] ?? 'image/png';
}

export function isPdfPasswordError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return name === 'PasswordException' || (typeof message === 'string' && /password/i.test(message));
}

/** Try no password first, then each saved password in order. Returns undefined when every attempt was a password failure. */
export async function openWithPasswords<T>(load: (password?: string) => Promise<T>, passwords: string[]): Promise<T | undefined> {
  const attempts: (string | undefined)[] = [undefined, ...passwords.filter(p => p.length > 0)];
  for (const password of attempts) {
    try {
      return await load(password);
    } catch (error) {
      if (!isPdfPasswordError(error)) throw error;
    }
  }
  return undefined;
}

export function joinPdfPages(pages: string[]): string {
  return pages.map((page, idx) => `--- page ${idx + 1} ---\n\n${page.trim()}`).join('\n\n');
}

function meaningfulChars(text: string): number {
  return text.replace(/\s+/g, '').length;
}

function capText(text: string): string {
  return text.length > MAX_EXTRACTED_CHARS ? text.slice(0, MAX_EXTRACTED_CHARS) : text;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function textResult(method: 'docx' | 'html' | 'plain', raw: string): DocumentTextResult {
  const text = capText(raw.replace(/\r\n/g, '\n').trim());
  if (!text) return { ok: false, reason: 'empty', message: 'Document has no text' };
  return { ok: true, method, text, pages: 1, images: [] };
}

export async function renderPdfPage(pdf: PdfProxy, page: number): Promise<string> {
  const viewport = (await pdf.getPage(page)).getViewport({ scale: 1 });
  const scale = Math.min(2, 2200 / Math.max(viewport.width, viewport.height, 1));
  const png = await renderPageAsImage(pdf, page, { canvasImport: () => import('@napi-rs/canvas'), scale });
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
}

/** Whether this password opens the PDF. Throws when the file is not a readable PDF. */
export async function pdfOpens(bytes: Buffer, password: string): Promise<boolean> {
  const pdf = await openWithPasswords<PdfProxy>((p) => getDocumentProxy(new Uint8Array(bytes), { ...(p !== undefined ? { password: p } : {}), verbosity: 0 }), [password]);
  await pdf?.loadingTask.destroy().catch(() => undefined);
  return !!pdf;
}

async function extractPdf(bytes: Buffer, passwords: string[]): Promise<DocumentTextResult> {
  const pdf = await openWithPasswords<PdfProxy>(
    password => getDocumentProxy(new Uint8Array(bytes), { ...(password !== undefined ? { password } : {}), verbosity: 0 }),
    passwords
  );
  if (!pdf) {
    return {
      ok: false,
      reason: 'needs_password',
      message: passwords.length ? 'None of the saved passwords unlock this PDF' : 'PDF is password protected',
    };
  }

  try {
    if (pdf.numPages > 150) return { ok: false, reason: 'unsupported', message: 'Review the original. The PDF exceeds 150 pages.' };
    const { totalPages, text: pageTexts } = await extractText(pdf, { mergePages: false });
    const pages = Math.max(totalPages, 1);
    const text = capText(joinPdfPages(pageTexts));
    const meaningful = pageTexts.reduce((sum, page) => sum + meaningfulChars(page), 0);

    if (meaningful / pages >= MIN_TEXT_CHARS_PER_PAGE) {
      return { ok: true, method: 'pdf_text', text, pages, pageTexts, images: [] };
    }

    const images: string[] = [];
    try {
      for (let pageNo = 1; pageNo <= Math.min(totalPages, MAX_VISION_PAGES); pageNo++) {
        images.push(await renderPdfPage(pdf, pageNo));
      }
    } catch (error) {
      if (meaningful > 0) return { ok: true, method: 'pdf_text', text, pages, pageTexts, images: [] };
      return { ok: false, reason: 'error', message: `Could not render scanned PDF: ${errorMessage(error)}` };
    }

    if (!images.length) {
      if (meaningful > 0) return { ok: true, method: 'pdf_text', text, pages, pageTexts, images: [] };
      return { ok: false, reason: 'empty', message: 'PDF has no pages' };
    }
    return { ok: true, method: 'pdf_vision', text: meaningful > 0 ? text : '', pages, images };
  } finally {
    await pdf.loadingTask.destroy().catch(() => undefined);
  }
}

export async function extractDocumentText(input: DocumentInput): Promise<DocumentTextResult> {
  try {
    const bytes = input.bytes;
    if (!bytes || bytes.byteLength === 0) return { ok: false, reason: 'empty', message: 'Document is empty' };
    const kind = detectDocumentKind(input.mimeType, input.filename, bytes);

    switch (kind) {
      case 'pdf':
        return await extractPdf(bytes, input.passwords);
      case 'image': {
        if (!input.explicitUpload && bytes.byteLength < MIN_IMAGE_BYTES) {
          return { ok: false, reason: 'unsupported', message: 'Image is too small to be a document (likely a logo)' };
        }
        const dataUrl = `data:${imageMimeType(input.mimeType, input.filename)};base64,${bytes.toString('base64')}`;
        return { ok: true, method: 'image_vision', text: '', pages: 1, images: [dataUrl] };
      }
      case 'spreadsheet': {
        const book = read(bytes, { type: 'buffer', dense: true, sheetRows: 250 });
        return textResult('plain', book.SheetNames.slice(0, 5).map(name =>
          utils.sheet_to_csv(book.Sheets[name], { FS: '\t' })).join('\n'));
      }
      case 'docx': {
        const { value } = await mammoth.extractRawText({ buffer: bytes });
        return textResult('docx', value);
      }
      case 'html':
        return textResult('html', htmlToPlainText(bytes.toString('utf8')));
      case 'plain':
        return textResult('plain', bytes.toString('utf8'));
      default:
        return { ok: false, reason: 'unsupported', message: `Unsupported document type: ${input.mimeType || input.filename}` };
    }
  } catch (error) {
    return { ok: false, reason: 'error', message: errorMessage(error) };
  }
}


