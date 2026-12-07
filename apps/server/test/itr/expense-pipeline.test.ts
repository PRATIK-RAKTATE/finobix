import assert from 'node:assert/strict';
import test from 'node:test';
import { BrainerError } from '../../src/brainer/index.js';
import type { Bill } from '../../src/itr/models.js';
import type { ExpenseExtraction } from '../../src/itr/extraction.types.js';
import type { ItrAi } from '../../src/itr/services/ai.service.js';
import { groupDuplicateItems, type DedupeItem } from '../../src/itr/services/expense-dedupe.js';
import { ExpenseExtractor } from '../../src/itr/services/expense-extractor.service.js';

const expense = {
  _id: 'bill', userId: 'user', fy: '2025-26', accountId: 'mailbox', messageId: 'message',
  documentSource: 'email_body', filename: 'invoice.txt', mimeType: 'text/plain',
  fromEmail: 'receipts@example.com', emailDate: Date.parse('2025-06-01'), subject: 'Invoice INV-100',
  status: 'processing', reasons: ['gmail_query'], createdAt: 0, updatedAt: 0, runId: 'run',
} satisfies Bill;

const decision = {
  title: 'Cloud Invoice', description: 'Monthly hosting', purpose: 'Hosting',
  documentType: 'invoice', vendorName: 'Cloud', vendorGstin: null, invoiceNumber: 'INV-100',
  invoiceDate: '2025-06-01', currency: 'INR', subtotal: 100, cgst: 9, sgst: 9, igst: null, taxTotal: 18,
  total: 118, paymentMethod: 'Card', lineItems: [{ description: 'Hosting', amount: 100 }],
  itrSection: 'business_expense', evidence: [{ field: 'total', quote: 'Total Rs 118.00' }], confidence: 0.98,
} satisfies ExpenseExtraction;

const input = {
  expense, document: { ok: true as const, method: 'plain' as const, text: 'Cloud invoice INV-100 2025-06-01. Total Rs 118.00', pages: 1, images: [] },
  settings: { senderDomains: [], sectionRules: [] }, signal: new AbortController().signal,
};

function model(primary: ExpenseExtraction, high?: ExpenseExtraction): ItrAi {
  const unavailable = async () => { throw new BrainerError('NO_ROUTE'); };
  return {
    decisions: { low: unavailable, medium: async () => ({ output: { decision: primary, text: null }, usage: {} }) },
    text: { high: high ? async () => ({ output: { text: JSON.stringify(high) }, usage: {} }) : unavailable },
    vision: { medium: unavailable },
  };
}

test('grounded invoice passes on the first attempt', async () => {
  const result = await new ExpenseExtractor(model(decision)).extract(input);
  assert.equal(result.validation.passed, true);
  assert.equal(result.usage.length, 1);
});

test('an ungrounded model amount escalates, with the primary preserved if the route is unavailable', async () => {
  const invalid = { ...decision, total: 999 };
  const escalated = await new ExpenseExtractor(model(invalid, decision)).extract(input);
  assert.equal(escalated.extraction.total, 118);
  assert.equal(escalated.validation.passed, true);
  const primary = await new ExpenseExtractor(model(invalid)).extract(input);
  assert.equal(primary.extraction.total, 999);
  assert.equal(primary.validation.passed, false);
});

test('dedupe prefers a human-approved bill and separates different invoice numbers', () => {
  const a: DedupeItem = {
    _id: 'a', status: 'approved', vendor: 'Cloud Pvt Ltd', invoiceNumber: 'INV-100', amount: 11800,
    date: 0, emailDate: 0, documentType: 'invoice', documentSource: 'email_body',
  };
  const b = { ...a, _id: 'b', status: 'extracted' as const, documentType: 'tax_invoice' as const, documentSource: 'attachment' as const };
  assert.deepEqual(groupDuplicateItems([a, b, { ...b, _id: 'c', invoiceNumber: 'INV-101' }]), [{ primaryId: 'a', duplicateIds: ['b'] }]);
});
