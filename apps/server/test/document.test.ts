import assert from 'node:assert/strict';
import test from 'node:test';
import { ZipArchive } from 'archiver';
import { buildPdf } from './itr/pdf.js';
import { detectDocumentKind, extractDocumentText, joinPdfPages, openWithPasswords } from '../src/email/services/document.service.js';

async function buildDocx(paragraphs: string[]): Promise<Buffer> {
  const zip = new ZipArchive({ zlib: { level: 1 } });
  const chunks: Buffer[] = [];
  zip.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve, reject) => {
    zip.on('end', () => resolve());
    zip.on('error', reject);
  });
  zip.append(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    { name: '[Content_Types].xml' }
  );
  zip.append(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    { name: '_rels/.rels' }
  );
  const body = paragraphs.map(p => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('');
  zip.append(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    { name: 'word/document.xml' }
  );
  await zip.finalize();
  await done;
  return Buffer.concat(chunks);
}

const INVOICE_CONTENT = 'BT /F1 10 Tf 10 250 Td (Tax Invoice INV-2025-001 Total Rs 1180.00 GSTIN 27AAAAA0000A1Z5 paid) Tj ET';

test('extractDocumentText reads the text layer of a PDF', async () => {
  const result = await extractDocumentText({ bytes: buildPdf(INVOICE_CONTENT), mimeType: 'application/pdf', filename: 'invoice.pdf', passwords: [] });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.method, 'pdf_text');
  assert.equal(result.pages, 1);
  assert.deepEqual(result.images, []);
  assert.match(result.text, /^--- page 1 ---/);
  assert.match(result.text, /INV-2025-001/);
  assert.match(result.text, /1180\.00/);
});

test('PDF sniffing works when the mime type is generic', async () => {
  const result = await extractDocumentText({ bytes: buildPdf(INVOICE_CONTENT), mimeType: 'application/octet-stream', filename: 'download', passwords: [] });
  assert.equal(result.ok && result.method, 'pdf_text');
});

test('password-protected PDF needs a password, then unlocks with the right one', async () => {
  const bytes = buildPdf(INVOICE_CONTENT, 'ABCD1234');

  const locked = await extractDocumentText({ bytes, mimeType: 'application/pdf', filename: 'statement.pdf', passwords: [] });
  assert.equal(locked.ok, false);
  assert.equal(!locked.ok && locked.reason, 'needs_password');

  const wrong = await extractDocumentText({ bytes, mimeType: 'application/pdf', filename: 'statement.pdf', passwords: ['nope', 'still-no'] });
  assert.equal(!wrong.ok && wrong.reason, 'needs_password');

  const unlocked = await extractDocumentText({ bytes, mimeType: 'application/pdf', filename: 'statement.pdf', passwords: ['wrong', 'ABCD1234'] });
  assert.equal(unlocked.ok, true);
  assert.match(unlocked.ok ? unlocked.text : '', /INV-2025-001/);
});

test('openWithPasswords tries no password first, then each password in order', async () => {
  const tried: (string | undefined)[] = [];
  const passwordError = Object.assign(new Error('Incorrect Password'), { name: 'PasswordException' });
  const load = async (password?: string) => {
    tried.push(password);
    if (password !== 'second') throw passwordError;
    return 'opened';
  };
  assert.equal(await openWithPasswords(load, ['first', 'second', 'third']), 'opened');
  assert.deepEqual(tried, [undefined, 'first', 'second']);

  tried.length = 0;
  assert.equal(await openWithPasswords(load, ['x']), undefined);
  assert.deepEqual(tried, [undefined, 'x']);

  await assert.rejects(openWithPasswords(async () => { throw new Error('Invalid PDF structure'); }, ['a']), /Invalid PDF/);
});

test('scanned PDF without a text layer is rendered to page images for vision', async () => {
  const result = await extractDocumentText({
    bytes: buildPdf('0 0 1 rg 20 20 200 200 re f'),
    mimeType: 'application/pdf',
    filename: 'scan.pdf',
    passwords: [],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.method, 'pdf_vision');
  assert.equal(result.images.length, 1);
  assert.match(result.images[0], /^data:image\/png;base64,iVBOR/);
});

test('broken PDF returns an error instead of throwing', async () => {
  const result = await extractDocumentText({ bytes: Buffer.from('%PDF-1.4\ngarbage'), mimeType: 'application/pdf', filename: 'x.pdf', passwords: [] });
  assert.equal(result.ok, false);
  assert.ok(!result.ok && ['error', 'empty'].includes(result.reason));
});

test('joinPdfPages separates pages', () => {
  assert.equal(joinPdfPages(['a ', ' b']), '--- page 1 ---\n\na\n\n--- page 2 ---\n\nb');
});

test('DOCX text, empty DOCX, corrupt DOCX and legacy .doc', async () => {
  const docx = await buildDocx(['Receipt No 42', 'Amount 500']);
  const ok = await extractDocumentText({ bytes: docx, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename: 'r.docx', passwords: [] });
  assert.equal(ok.ok && ok.method, 'docx');
  assert.match(ok.ok ? ok.text : '', /Receipt No 42\s+Amount 500/);

  const empty = await extractDocumentText({ bytes: await buildDocx([]), mimeType: '', filename: 'blank.docx', passwords: [] });
  assert.equal(!empty.ok && empty.reason, 'empty');

  const corrupt = await extractDocumentText({ bytes: Buffer.from('not a zip file'), mimeType: '', filename: 'bad.docx', passwords: [] });
  assert.equal(!corrupt.ok && corrupt.reason, 'error');

  const legacy = await extractDocumentText({ bytes: Buffer.from('binary'), mimeType: 'application/msword', filename: 'old.doc', passwords: [] });
  assert.equal(!legacy.ok && legacy.reason, 'unsupported');
});

test('HTML and plain text documents', async () => {
  const html = await extractDocumentText({
    bytes: Buffer.from('<html><style>p{}</style><body><p>Order total</p><p>&#8377;499 paid</p><script>x()</script></body></html>'),
    mimeType: 'text/html',
    filename: 'Your order.html',
    passwords: [],
  });
  assert.equal(html.ok && html.method, 'html');
  assert.equal(html.ok ? html.text : '', 'Order total\n ₹499 paid');

  const csv = await extractDocumentText({ bytes: Buffer.from('date,amount\n2025-05-01,100\n'), mimeType: 'text/csv', filename: 'a.csv', passwords: [] });
  assert.equal(csv.ok && csv.method, 'plain');

  const blank = await extractDocumentText({ bytes: Buffer.from('<p> </p>'), mimeType: 'text/html', filename: 'b.html', passwords: [] });
  assert.equal(!blank.ok && blank.reason, 'empty');

  const nothing = await extractDocumentText({ bytes: Buffer.alloc(0), mimeType: 'text/plain', filename: 'c.txt', passwords: [] });
  assert.equal(!nothing.ok && nothing.reason, 'empty');
});

test('images: small ones are skipped, large ones go to vision as data URLs', async () => {
  const small = await extractDocumentText({ bytes: Buffer.alloc(2000, 1), mimeType: 'image/png', filename: 'logo.png', passwords: [] });
  assert.equal(!small.ok && small.reason, 'unsupported');

  const big = await extractDocumentText({ bytes: Buffer.alloc(20_000, 1), mimeType: 'image/jpg', filename: 'receipt.jpg', passwords: [] });
  assert.equal(big.ok && big.method, 'image_vision');
  assert.ok(big.ok && big.images[0].startsWith('data:image/jpeg;base64,'));
  assert.equal(big.ok && big.text, '');

  const zip = await extractDocumentText({ bytes: Buffer.alloc(100, 1), mimeType: 'application/zip', filename: 'x.zip', passwords: [] });
  assert.equal(!zip.ok && zip.reason, 'unsupported');
});

test('detectDocumentKind uses mime type, extension and magic bytes', () => {
  assert.equal(detectDocumentKind('application/pdf', 'x'), 'pdf');
  assert.equal(detectDocumentKind('application/octet-stream', 'Invoice.PDF'), 'pdf');
  assert.equal(detectDocumentKind('image/webp', 'a'), 'image');
  assert.equal(detectDocumentKind('', 'a.docx'), 'docx');
  assert.equal(detectDocumentKind('text/html; charset=utf-8', 'a'), 'html');
  assert.equal(detectDocumentKind('application/octet-stream', 'a.bin'), 'unsupported');
});

