import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createBrainer } from '../../src/brainer/index.js';
import { connectDatabase } from '../../src/shared/db.js';
import { AiRate } from '../../src/shared/ai-rate.js';
import { itrCollections } from '../../src/itr/models.js';
import { ExpenseExtractor } from '../../src/itr/services/expense-extractor.service.js';
import { ItrAiService } from '../../src/itr/services/ai.service.js';

const uri = process.env.FINOBIX_TEST_MONGODB_URI;
const ocr = spawnSync('tesseract', ['--list-langs'], { encoding: 'utf8' });
const available = ocr.status === 0 && /\beng\b/.test(ocr.stdout);

test('image receipt goes through local OCR and vision with original pixels kept local', { skip: !uri || !available }, async t => {
  const canvas = await import('@napi-rs/canvas').catch(() => undefined);
  if (!canvas) { t.skip('Optional native canvas is unavailable'); return; }
  const database = await connectDatabase(uri!, 'finobix_itr_vision_' + randomUUID().replaceAll('-', ''));
  const { brainer, close } = await createBrainer({ BRAINER_MODE: 'memory' });
  t.after(async () => {
    await close();
    await database.db.dropDatabase();
    await database.close();
  });
  const image = canvas.createCanvas(1000, 240);
  const ctx = image.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 1000, 240);
  ctx.fillStyle = '#000000';
  ctx.font = '30px sans-serif';
  ctx.fillText('Image receipt from Hosting Co', 40, 50);
  ctx.fillText('Date 2025-06-14. Amount paid Rs 126.30', 40, 100);
  ctx.fillText('PAN: ABCDE1234F', 40, 150);
  const original = image.toDataURL('image/png');
  const decision = {
    documentType: 'receipt', title: 'Image receipt', description: 'Hosting', purpose: 'Hosting', vendorName: 'Hosting Co',
    vendorGstin: null, invoiceNumber: null, invoiceDate: '2025-06-14', currency: 'INR',
    subtotal: null, cgst: null, sgst: null, igst: null, taxTotal: null, total: 126.3, paymentMethod: null, lineItems: [],
    itrSection: 'business_expense', evidence: [{ field: 'total', quote: 'Amount paid Rs 126.30' }], confidence: 0.98,
  };
  t.mock.method(brainer.vision, 'medium', async (req: { input: { messages: { content: unknown }[] } }) => {
    const parts = req.input.messages[1].content as { type: string; image_url?: { url: string } }[];
    const output = parts.find(part => part.type === 'image_url')?.image_url?.url;
    assert.ok(output?.startsWith('data:image/png;base64,'));
    assert.notEqual(output, original);
    const check = spawnSync('tesseract', ['stdin', 'stdout'], {
      input: Buffer.from(output!.split(',')[1], 'base64'), encoding: 'utf8',
    });
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /126[.,]30/);
    assert.doesNotMatch(check.stdout, /ABCDE1234F/);
    return { output: { text: JSON.stringify(decision) }, usage: { reportedUsd: 0.001 } };
  });
  const c = await itrCollections(database.db);
  const ai = new ItrAiService(brainer, c.budgets, async () => {}, new AiRate(database.db.collection('ai_rate'), 60), 5_000_000);
  const workerAi = ai.for({ userId: 'owner', kind: 'itr_extract', subjectId: 'bill', subjectType: 'itr_bill' });
  const extracted = await new ExpenseExtractor(workerAi).extract({
    expense: {
      _id: 'bill', userId: 'owner', fy: '2025-26', accountId: 'account', messageId: 'message', runId: 'run',
      documentSource: 'attachment', filename: 'receipt.png', mimeType: 'image/png', subject: 'Photo receipt', fromEmail: 'vendor@example.com',
      emailDate: Date.parse('2025-06-14'), reasons: ['gmail_query'], status: 'processing', createdAt: 0, updatedAt: 0,
    },
    document: { ok: true, text: '', pages: 1, images: [original], method: 'image_vision' },
    settings: { senderDomains: [], sectionRules: [] }, signal: new AbortController().signal,
  });
  assert.equal(extracted.extraction.total, 126.3);
  assert.equal(extracted.validation.passed, false);
  assert.ok(extracted.validation.issues.some(issue => issue.code === 'vision_review'));
});
