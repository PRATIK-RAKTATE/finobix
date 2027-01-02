import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGmailMessage } from '../src/email/services/gmail.service.js';
import { bodyText, htmlToPlainText } from '../src/email/services/sanitize.service.js';
import { classifyText, fitText, looksLikePayment } from '../src/mail/text.js';

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const padding = '&zwnj;&nbsp;'.repeat(90);
const nested = (t: string) => `<table width="100%" role="presentation"><tr><td style="padding:0"><table><tr><td><span>${t}</span></td></tr></table></td></tr></table>`;
const receipt = `<html><head><title>Your order</title><style>.a{color:red}</style></head><body>
<div style="display:none;max-height:0">Order delivered ${padding}</div>
${Array.from({ length: 20 }, () => nested('&nbsp;')).join('\n')}
${nested('Hi Rahul, your order is delivered')}
${nested('Item: Paneer Tikka x1 &#8377;349.00')} ${nested('Taxes &#8377;17.45')} ${nested('Total paid &#8377;366.45 via UPI')}
${Array.from({ length: 40 }, () => nested('Download app &middot; Terms &middot; Privacy &rsquo;')).join('')}
</body></html>`;

test('HTML mail becomes clean text: no entity junk, no hidden preview padding, no space runs', () => {
  const text = htmlToPlainText(receipt);
  assert.doesNotMatch(text, /&[a-z]+;/i, 'no literal entities');
  assert.doesNotMatch(text, /‌|Order delivered/, 'hidden preview text is dropped');
  assert.doesNotMatch(text, / {2}/, 'no runs of spaces');
  assert.match(text, /Total paid ₹366\.45 via UPI/);
  assert.ok(text.indexOf('366.45') < 200, `the total is near the start, at ${text.indexOf('366.45')}`);
});

test('a "view in browser" plain-text part does not hide the HTML receipt', () => {
  const stub = 'To view this email, open it in a browser: https://example.com/view?id=abc';
  const message = parseGmailMessage({
    id: 'x', threadId: 't', snippet: '',
    payload: { mimeType: 'multipart/alternative', headers: [{ name: 'From', value: 'a@b.in' }], parts: [
      { mimeType: 'text/plain', body: { data: b64(stub) } },
      { mimeType: 'text/html', body: { data: b64(receipt) } },
    ] },
  });
  assert.match(message.textBody ?? '', /₹366\.45/);
  // A real plain-text part is kept.
  const plain = 'Your payment of Rs 1,499.00 to ACME was successful. Reference 12345. Thank you for shopping with us.';
  assert.equal(bodyText(plain, `<p>${plain}</p>`), plain);
});

test('long text keeps its start, its total lines and its end', () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `Line item ${i} description goes here`);
  lines.splice(1500, 0, 'Grand total ₹12,345.00');
  lines.push('Amount payable Rs. 12,345.00');
  const fitted = fitText(lines.join('\n'), 6000);
  assert.ok(fitted.length <= 6000, `fits: ${fitted.length}`);
  assert.match(fitted, /^Line item 0 /);
  assert.match(fitted, /Grand total ₹12,345\.00/, 'a total in the middle is kept');
  assert.match(fitted, /Amount payable Rs\. 12,345\.00$/, 'the end is kept');
});

test('the sorting step sees total lines past its character budget', () => {
  const text = `${'Thanks for your order. '.repeat(100)}\nOrder total ₹2,550.19`;
  const head = classifyText(text, 1500);
  assert.ok(head.length <= 1500);
  assert.match(head, /Order total ₹2,550\.19/);
});

test('payment mail is read even when the sorter calls it non-financial; promotions are not', () => {
  assert.equal(looksLikePayment('Hi, amount paid: ₹366.45 via UPI', []), true);
  assert.equal(looksLikePayment('Your invoice INV-22 for Rs. 1,180.00 is attached', []), true);
  assert.equal(looksLikePayment('Hello', ['Invoice_Dec.pdf']), true);
  assert.equal(looksLikePayment('Flat ₹200 off on orders above ₹999! Shop now', []), false);
  assert.equal(looksLikePayment('Your weekly newsletter', ['logo.png']), false);
  for (const text of ['Thank you for your purchase\nTotal ₹499', 'Total: ₹499', 'Total\n₹499', 'You rode with Ola\n₹249']) assert.equal(looksLikePayment(text, []), true, text);
  for (const text of ['Total savings ₹500', 'Thank you for your order! Get ₹200 off next time', 'New arrivals\n₹499']) assert.equal(looksLikePayment(text, []), false, text);
});
