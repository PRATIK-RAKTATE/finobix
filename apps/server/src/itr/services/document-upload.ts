import { basename } from 'node:path/posix';
import { fromBufferPromise } from 'yauzl';
import { ApiError } from '../../shared/http.js';
import { detectDocumentKind, fileExtension, imageMimeType } from './document.service.js';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_BATCH_BYTES = 100 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 40;
export type UploadFile = { filename: string; mimeType: string; bytes: Buffer };

const mimeTypes: Record<string, string> = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
  csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain',
};

function documentFile(file: UploadFile): UploadFile {
  if (!file.bytes.length) throw new ApiError('VALIDATION_ERROR', 'Uploaded files must contain data.');
  const filename = basename(file.filename.replaceAll('\\', '/')).replace(/[\x00-\x1f]/g, '').trim();
  if (!filename || filename.length > 200) throw new ApiError('VALIDATION_ERROR', 'Use a filename of 1 to 200 characters.');
  const ext = fileExtension(filename);
  const kind = detectDocumentKind(file.mimeType, filename, file.bytes);
  const mimeType = mimeTypes[ext] ?? (kind === 'pdf' ? mimeTypes.pdf : kind === 'image' ? imageMimeType(file.mimeType, filename) : undefined);
  if (!mimeType) throw new ApiError('UNSUPPORTED_MEDIA_TYPE', 'Upload PDF, image, DOCX, XLS, XLSX, CSV, TXT or ZIP files.');
  return { ...file, filename, mimeType };
}

async function validateOfficeArchive(file: UploadFile) {
  if (!['docx', 'xlsx'].includes(fileExtension(file.filename)) || file.bytes.subarray(0, 2).toString() !== 'PK') return;
  try {
    const archive = await fromBufferPromise(file.bytes, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
    try {
      if (archive.entryCount > 4096) throw new ApiError('PAYLOAD_TOO_LARGE', 'The Office document contains too many parts.');
      let bytes = 0;
      for await (const entry of archive.eachEntry()) {
        if (entry.fileName.endsWith('/')) continue;
        if (bytes + entry.uncompressedSize > MAX_BATCH_BYTES) {
          throw new ApiError('PAYLOAD_TOO_LARGE', 'The Office document exceeds the expanded size limit.');
        }
        for await (const chunk of await archive.openReadStreamPromise(entry)) bytes += (chunk as Buffer).length;
      }
    } finally {
      archive.close();
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('VALIDATION_ERROR', 'The Office document is damaged or encrypted.');
  }
}

export async function expandUploads(files: UploadFile[]) {
  const output: UploadFile[] = [];
  let total = 0;
  const add = async (file: UploadFile) => {
    total += file.bytes.length;
    if (file.bytes.length > MAX_UPLOAD_BYTES || total > MAX_BATCH_BYTES || output.length >= MAX_UPLOAD_FILES) {
      throw new ApiError('PAYLOAD_TOO_LARGE', 'The upload exceeds the document count or size limit.');
    }
    const validated = documentFile(file);
    await validateOfficeArchive(validated);
    output.push(validated);
  };
  for (const file of files) {
    if (fileExtension(file.filename) !== 'zip') { await add(file); continue; }
    try {
      const zip = await fromBufferPromise(file.bytes, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
      try {
        if (zip.entryCount > MAX_UPLOAD_FILES * 3) throw new ApiError('PAYLOAD_TOO_LARGE', 'The ZIP has too many entries.');
        for await (const entry of zip.eachEntry()) {
          if (entry.fileName.endsWith('/') || entry.fileName.startsWith('__MACOSX/') || basename(entry.fileName).startsWith('.')) continue;
          if (fileExtension(entry.fileName) === 'zip') throw new ApiError('VALIDATION_ERROR', 'Nested ZIP files are unsupported.');
          if (entry.uncompressedSize > MAX_UPLOAD_BYTES || total + entry.uncompressedSize > MAX_BATCH_BYTES || output.length >= MAX_UPLOAD_FILES) {
            throw new ApiError('PAYLOAD_TOO_LARGE', 'The ZIP exceeds the expanded file count or size limit.');
          }
          const chunks: Buffer[] = [];
          for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(Buffer.from(chunk));
          await add({ filename: entry.fileName, bytes: Buffer.concat(chunks), mimeType: '' });
        }
      } finally {
        zip.close();
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError('VALIDATION_ERROR', 'The ZIP is damaged, encrypted, or contains unsupported entries.');
    }
  }
  if (!output.length) throw new ApiError('VALIDATION_ERROR', 'Choose at least one document.');
  return output;
}
