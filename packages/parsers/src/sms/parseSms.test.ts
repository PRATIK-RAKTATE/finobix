import { describe, expect, it } from 'vitest';
import { dedupeTransactions, latestBalances } from '../aggregate';
import { isFinancialSmsCandidate, parseSms, shouldIngestSms, type RawSms } from './parseSms';
import { institutionForEmail } from '../email/parseEmail';
import { senderHeader } from './sender';

const at = Date.parse('2026-11-20T10:30:00+05:30');
const sms = (address: string, body: string, id = '1', date = at): RawSms => ({ id, address, body, date });

describe('senderHeader', () => {
  it('strips operator prefix and TRAI suffix', () => {
    expect(senderHeader('VM-HDFCBK')).toBe('HDFCBK');
    expect(senderHeader('AX-ICICIT-S')).toBe('ICICIT');
    expect(senderHeader('+919876543210')).toBeNull();
  });
});

describe('parseSms', () => {
  it('parses an HDFC UPI debit with balance', () => {
    const r = parseSms(
      sms(
        'VM-HDFCBK',
        'Sent Rs.250.00 From HDFC Bank A/C *4321 To swiggy@ybl On 20/11/26 Ref 432198765432 Not You? Call 18002586161',
      ),
    );
    expect(r?.transaction).toMatchObject({
      direction: 'debit',
      amountPaise: 25000,
      institution: 'HDFC',
      accountLast4: '4321',
      channel: 'upi',
      counterparty: 'swiggy@ybl',
      reference: '432198765432',
      categoryId: 'food',
    });
  });

  it('does not take the balance as the amount', () => {
    const r = parseSms(
      sms(
        'JD-SBIUPI-S',
        'Dear UPI user A/C X9876 debited by 1,200.50 on date 20Nov26 trf to AMAZON PAY Refno 512345678901. Avl Bal Rs 15,430.25 -SBI',
      ),
    );
    expect(r?.transaction).toMatchObject({ direction: 'debit', amountPaise: 120050, counterparty: 'AMAZON PAY' });
    expect(r?.balance).toMatchObject({ balancePaise: 1543025, accountLast4: '9876', institution: 'SBI' });
  });

  it('parses a credit card spend as a debit', () => {
    const r = parseSms(
      sms('AD-ICICIT', 'INR 1,499.00 spent using ICICI Bank Card XX1122 on 20-Nov-26 on AMAZON. Avl Limit: INR 48,501.00'),
    );
    expect(r?.transaction).toMatchObject({
      direction: 'debit',
      amountPaise: 149900,
      accountKind: 'card',
      accountLast4: '1122',
      categoryId: 'shopping',
    });
  });

  it('handles "Credit Card" wording without flipping direction', () => {
    const r = parseSms(
      sms('VM-AXISCC', 'Rs 800 spent on Axis Bank Credit Card no. XX5566 at UBER INDIA on 20-11-26.'),
    );
    expect(r?.transaction?.direction).toBe('debit');
    expect(r?.transaction?.categoryId).toBe('transport');
  });

  it('parses a salary credit', () => {
    const r = parseSms(
      sms(
        'VK-KOTAKB',
        'Rs 85,000.00 credited to your Kotak A/c XX7788 on 20-11-2026 by NEFT from ACME PVT LTD SALARY NOV. Avl bal Rs 1,02,345.00',
      ),
    );
    expect(r?.transaction).toMatchObject({ direction: 'credit', amountPaise: 8500000, categoryId: 'salary' });
    expect(r?.balance?.balancePaise).toBe(10234500);
  });

  it('parses a balance-only alert', () => {
    const r = parseSms(sms('VM-HDFCBK', 'Available Bal in HDFC Bank A/c XX4321 on 20-NOV-26 is INR 12,000.00'));
    expect(r?.transaction).toBeNull();
    expect(r?.balance).toMatchObject({ balancePaise: 1200000, accountLast4: '4321' });
  });

  it.each([
    ['OTP', 'VM-HDFCBK', '123456 is your OTP for txn of Rs 500 at AMAZON. Do not share.'],
    ['reminder', 'VM-HDFCCC', 'Payment of Rs 4,500 is due on 25-Nov-26 for your Card XX1122.'],
    ['future debit', 'VM-ICICIB', 'Rs 999 will be debited from A/c XX1234 on 01-Dec for NETFLIX mandate.'],
    ['collect request', 'VM-HDFCBK', 'ravi@okaxis has requested Rs 300 via UPI. Pay in your UPI app.'],
    ['promo', 'VM-AXISBK', 'Get a pre-approved loan up to Rs 5,00,000 instantly!'],
    ['personal number', '+919876543210', 'Sent you Rs 500 for dinner'],
  ])('ignores %s', (_label, address, body) => {
    expect(parseSms(sms(address, body))).toBeNull();
  });

  it('accepts unknown bank senders only when strongly transactional', () => {
    expect(parseSms(sms('VM-RBLBNK', 'Rs 340 debited from A/c XX4455 to ZOMATO on 20-11-26'))?.transaction?.institution).toBe(
      'RBLBNK',
    );
    expect(parseSms(sms('VM-RBLBNK', 'Shop now and get Rs 340 off!'))).toBeNull();
  });
});

describe('aggregation', () => {
  it('drops the same spend reported twice', () => {
    const a = parseSms(sms('VM-HDFCBK', 'Sent Rs.250.00 From HDFC Bank A/C *4321 To swiggy@ybl Ref 111111111', 'a'))!.transaction!;
    const b = parseSms(
      sms('VM-HDFCBK', 'Rs.250.00 debited from A/c XX4321 to swiggy@ybl UPI Ref 111111111', 'b', at + 60_000),
    )!.transaction!;
    expect(dedupeTransactions([a, b])).toHaveLength(1);
  });

  it('keeps the newest balance per account', () => {
    const older = parseSms(sms('VM-HDFCBK', 'Avl Bal in A/c XX4321 is INR 100.00', '1', at))!.balance!;
    const newer = parseSms(sms('VM-HDFCBK', 'Avl Bal in A/c XX4321 is INR 200.00', '2', at + 1000))!.balance!;
    expect(latestBalances([older, newer])).toEqual([newer]);
  });
});

describe('email', async () => {
  const { parseEmail, isFinancialEmail, institutionForEmail } = await import('../email/parseEmail');

  it('maps bank domains, including subdomains', () => {
    expect(institutionForEmail('alerts@hdfcbank.net')).toBe('HDFC');
    expect(institutionForEmail('cc.statements@mail.icicibank.com')).toBe('ICICI');
    expect(institutionForEmail('friend@gmail.com')).toBeNull();
  });

  it('flags receipts from any sender as financial', () => {
    expect(isFinancialEmail({ fromEmail: 'noreply@swiggy.in', subject: 'Your Swiggy order receipt' })).toBe(true);
    expect(isFinancialEmail({ fromEmail: 'friend@gmail.com', subject: 'Weekend plans' })).toBe(false);
  });

  it('parses an HDFC alert email', () => {
    const r = parseEmail({
      id: 'g1',
      fromEmail: 'alerts@hdfcbank.net',
      subject: 'You have done a UPI txn. Check details!',
      text: 'Dear Customer, Rs.499.00 has been debited from account **4321 to VPA zomato@hdfcbank ZOMATO on 20-11-26. Your UPI transaction reference number is 412345678901.',
      date: at,
    });
    expect(r?.transaction).toMatchObject({
      id: 'email:g1',
      source: 'email',
      institution: 'HDFC',
      amountPaise: 49900,
      direction: 'debit',
      accountLast4: '4321',
      categoryId: 'food',
    });
  });

  it('leaves merchant receipts to AI extraction', () => {
    expect(
      parseEmail({ id: 'g2', fromEmail: 'noreply@swiggy.in', subject: 'Order receipt', text: 'Total ₹349', date: at }),
    ).toBeNull();
  });
});

describe('shouldIngestSms', () => {
  it('keeps parsed transactions and unparsed messages with an amount', () => {
    expect(shouldIngestSms(sms('VM-HDFCBK', 'Rs.500.00 debited from a/c **1234 on 20-11-26 to VPA shop@okaxis. Avl bal Rs.1,000.00'))).toBe(true);
    expect(shouldIngestSms(sms('VM-HDFCBK', 'Your reward of Rs 250 is now credited as points'))).toBe(true);
  });

  it('drops OTPs and messages without an amount', () => {
    expect(shouldIngestSms(sms('VM-HDFCBK', '123456 is your OTP for txn of Rs 500 at AMAZON. Do not share.'))).toBe(false);
    expect(shouldIngestSms(sms('VM-HDFCBK', 'Your debit card has been dispatched'))).toBe(false);
  });
});

describe('isFinancialSmsCandidate', () => {
  it('admits financial alerts from listed senders even without a parsed transaction', () => {
    const statement = sms('VM-HDFCBK-S', 'Your account statement is ready');
    expect(parseSms(statement)).toBeNull();
    expect(isFinancialSmsCandidate(statement)).toBe(true);
    expect(isFinancialSmsCandidate(sms('JD-SBIUPI-S', 'A/C X9876 debited by 1,200.50'))).toBe(true);
    expect(isFinancialSmsCandidate(sms('VM-HDFCBK', 'Avl Bal Rs 9850'))).toBe(true);
  });

  it.each([
    ['VM-HDFCBK', 'Your OTP for Rs 250 is 123456'],
    ['VM-HDFCBK', 'Use security code 123456 to confirm your purchase of Rs 250'],
    ['VM-HDFCBK', 'Get a pre-approved loan up to Rs 5,00,000'],
    ['VM-HDFCBK', 'Your debit card has been dispatched'],
    ['VM-HDFCBK-P', 'Spend Rs 250 and earn a reward'],
    ['VM-FAKEHDFCBK', 'Rs 250 debited from A/c XX4321'],
    ['+919000000000', 'A/c XX4321 debited by Rs. 250 - HDFC Bank'],
    ['+919000000000', 'Please send Rs 250 for dinner'],
  ])('keeps ineligible content on device (%s)', (address, body) => {
    expect(isFinancialSmsCandidate(sms(address, body))).toBe(false);
  });
});

// Real Bank of Maharashtra / IPPB formats (names, numbers and RRNs changed).
describe('Bank of Maharashtra and IPPB formats', () => {
  it('parses a BoM UPI debit with the payee after "payment to"', () => {
    const r = parseSms(
      sms(
        'AD-MAHABK-S',
        'A/c X4321 debited by Rs. 10.00 for UPI payment to New Sahara Pan on 28-Nov-26 RRN: 371040260000. if not you, call 18002123646 / SMS BLOCK UPI to 9930680418 -Bank of Maharashtra',
      ),
    );
    expect(r?.transaction).toMatchObject({
      institution: 'BOM',
      direction: 'debit',
      amountPaise: 1000,
      accountLast4: '4321',
      channel: 'upi',
      counterparty: 'New Sahara Pan',
      reference: '371040260000',
    });
  });

  it('parses a BoM UPI credit', () => {
    const r = parseSms(sms('AX-MAHABK-S', 'A/c X4321 credited with Rs. 200.00 on 20-Nov-26 from RAHUL KUMAR SHA RRN: 813044080000 -Bank of Maharashtra'));
    expect(r?.transaction).toMatchObject({ institution: 'BOM', direction: 'credit', amountPaise: 20000, counterparty: 'RAHUL KUMAR SHA' });
  });

  it('parses a BoM credit with balance and does not take "INR 2" as the payee', () => {
    const r = parseSms(
      sms(
        'JM-MAHABK-S',
        'Your a/c xxxx 4321 has been credited by INR 2,535.00 on 03-NOV-2026 by APB Credit Through PFMS A102600C80E00. A/c Bal is INR 14,144.85 CR and AVL Bal is INR 14,144.85-Bank of Maharashtra',
      ),
    );
    expect(r?.transaction).toMatchObject({ direction: 'credit', amountPaise: 253500, accountLast4: '4321', counterparty: 'APB Credit' });
    expect(r?.balance?.balancePaise).toBe(1414485);
  });

  it('parses a BoM AutoPay debit as auto-debit', () => {
    const r = parseSms(
      sms('VA-MAHABK-S', 'Your account has been successfully debited with Rs 249.00 on 19-Jul-26 towards ACME TECHNOLO for Autopay AutoPay, RRN 110251970000-Bank of Maharashtra'),
    );
    expect(r?.transaction).toMatchObject({ institution: 'BOM', direction: 'debit', amountPaise: 24900, channel: 'autodebit', counterparty: 'ACME TECHNOLO' });
  });

  it('ignores an AutoPay mandate being set up', () => {
    const m = sms('VM-MAHABK-S', 'Your AutoPay mandate with ASPRESENTED is successfully created towards ACME TECHNOLO from 19-Jul-26 to 30-Jun-36 for Rs 1649.00, RRN 620052770000-Bank of Maharashtra');
    expect(parseSms(m)).toBeNull();
    expect(shouldIngestSms(m)).toBe(false);
  });

  it('parses an IPPB debit and a balance alert', () => {
    const d = parseSms(sms('JX-IPBMSG-S', 'Your account has been successfully debited with Rs.2.00 on 040826 towards google for GOOGL 108827270000 -IPPB'));
    expect(d?.transaction).toMatchObject({ institution: 'IPPB', direction: 'debit', amountPaise: 200, counterparty: 'google' });
    const b = parseSms(sms('JM-IPBMSG-S', 'Dear Customer, Balance in your A/C XX9876 as on 17-06-2026 08:57 is Rs. 1,501.51. VISIT IPPB NEW WEBSITE AT https://ippbonline.bank.in -IPPB'));
    expect(b?.transaction).toBeNull();
    expect(b?.balance).toMatchObject({ institution: 'IPPB', accountLast4: '9876', balancePaise: 150151 });
  });
});

describe('non-transaction senders and notices', () => {
  it('never ingests promotional (-P) or government (-G) senders', () => {
    expect(shouldIngestSms(sms('JM-620016-P', 'Recharge now Jio no. 9999999999 with Rs.349 plan & get Exclusive Offer!'))).toBe(false);
    expect(shouldIngestSms(sms('JK-JIORCG-P', 'Recharge with Rs.349 and get Rs.349 free'))).toBe(false);
    expect(shouldIngestSms(sms('JZ-REGINF-G', 'Advisory: fine up to Rs 50,000 for SIM fraud'))).toBe(false);
  });

  it('ignores broker fund-balance reports and autopay setup notices', () => {
    expect(shouldIngestSms(sms('JD-NSESMS-S', 'BROKER LTD on 30-05-2026 reported your Fund bal Rs.0.000 & Securities bal 0.000. This excludes your Bank, DP & PMS bal with the broker-NSE'))).toBe(false);
    expect(shouldIngestSms(sms('AX-iPaytm-S', 'Congratulations! Automatic payment of Rs.480 for Google Play has been setup successfully - Paytm'))).toBe(false);
  });
});

// Some banks occasionally send alerts from a plain mobile number instead of their header.
describe('bank alerts sent from a mobile number', () => {
  const alert =
    'A/c X4321 debited by Rs. 11.00 for UPI payment to New Sahara Pan  on 28-Nov-26 RRN: 371040260001. if not you, call 18002123646 / SMS BLOCK UPI to 9930680418 -Bank of Maharashtra';

  it('parses a real bank alert from a phone number, using the bank named in the text', () => {
    const m = sms('+919512345678', alert);
    const r = parseSms(m);
    expect(r?.transaction).toMatchObject({ institution: 'BOM', direction: 'debit', amountPaise: 1100, accountLast4: '4321', counterparty: 'New Sahara Pan' });
    expect(shouldIngestSms(m)).toBe(true);
  });

  it('never ingests personal chats from phone numbers, even if they mention money', () => {
    for (const body of [
      'Bhai Rs 500 bhej de, kal wapas karta hu',
      'I paid Rs. 1200 for dinner, your share is 400',
      'My a/c got debited Rs 50 wrongly lol',
      'A/c X1234 debited by Rs. 99 -Not a real bank name',
    ]) {
      const m = sms('+919512345678', body);
      expect(parseSms(m), body).toBeNull();
      expect(shouldIngestSms(m), body).toBe(false);
    }
  });
});

describe('overdrawn balances', () => {
  it('reads "Bal ... DR" as a negative balance', () => {
    const r = parseSms(
      sms(
        'JM-MAHABK-S',
        'Your A/c No xxxxXXXXXXX9876 has been debited by Rs. 45,000.00 on 24-JUL-2026 with UTR No. MAHBN12345 in favour of NEFT MAHBN12345 SOME INSTITUTE .A/c Bal is Rs. 540.39 DR and AVL Bal is Rs.540.39-Bank of Maharashtra',
      ),
    );
    expect(r?.transaction).toMatchObject({ direction: 'debit', amountPaise: 4500000, accountLast4: '9876' });
    expect(r?.balance?.balancePaise).toBe(-54039);
  });
});

describe('references (B3)', () => {
  const ref = (body: string) => parseSms(sms('VM-HDFCBK', body, 'ref'))?.transaction?.reference;

  it('never takes an ordinary word as a reference', () => {
    expect(ref('Rs.100.00 debited from A/c XX4321 to SHOP. UPI txn successful')).toBeNull();
    expect(ref('Rs.100.00 debited from A/c XX4321 to SHOP. Txn details in app')).toBeNull();
  });

  it('still reads real references, also after a word that is not one', () => {
    expect(ref('Rs.100.00 debited from A/c XX4321 to SHOP. UPI Ref No 628709907888')).toBe('628709907888');
    expect(ref('Rs.100.00 debited from A/c XX4321. UPI txn successful. Ref 628709907888')).toBe('628709907888');
    expect(ref('Rs.100.00 debited from A/c XX4321. UTR HDFCN52026112312')).toBe('HDFCN52026112312');
  });
});

describe('duplicates (B1, B2)', () => {
  const tx = (id: string, over: object = {}) => ({ id, amountPaise: 10000, direction: 'debit' as const, accountLast4: '4321', reference: null as string | null, occurredAt: '2026-11-20T05:00:00.000Z', ...over });

  it('keeps two equal payments with different UPI references', () => {
    const later = { occurredAt: '2026-11-20T05:04:00.000Z' };
    expect(dedupeTransactions([tx('a', { reference: '111111111111' }), tx('b', { reference: '222222222222', ...later })])).toHaveLength(2);
    // A UTR and an order number can be the same payment.
    expect(dedupeTransactions([tx('a', { reference: '111111111111' }), tx('b', { reference: 'OD12345678', ...later })])).toHaveLength(1);
    expect(dedupeTransactions([tx('a', { reference: '111111111111' }), tx('b', later)])).toHaveLength(1);
  });

  it('keeps both sides of a self-transfer', () => {
    expect(dedupeTransactions([tx('a', { reference: '111111111111' }), tx('b', { reference: '111111111111', direction: 'credit', accountLast4: '9999' })])).toHaveLength(2);
  });
});

describe('bank email domains (B6)', () => {
  it.each([
    ['alerts@hdfcbank.bank.in', 'HDFC'], ['alerts@icici.bank.in', 'ICICI'], ['alerts@axis.bank.in', 'AXIS'], ['donotreply@alerts.sbi.bank.in', 'SBI'],
    ['x@welcome.americanexpress.com', 'AMEX'], ['x@rbl.bank.in', 'RBL'], ['x@mail.hsbc.co.in', 'HSBC'], ['x@sc.com', 'SCB'], ['x@au.bank.in', 'AU'], ['x@idbi.bank.in', 'IDBI'],
  ])('%s is %s', (from, code) => expect(institutionForEmail(from)).toBe(code));

  it('does not take look-alike domains', () => {
    expect(institutionForEmail('x@nothsbc.co.in')).toBeNull();
    expect(institutionForEmail('x@axis.bank.in.example.com')).toBeNull();
    expect(institutionForEmail('x@disc.com')).toBeNull();
  });
});

describe('debit card and bank account (B10)', () => {
  const account = (body: string) => { const t = parseSms(sms('VM-HDFCBK', body, 'b10'))!.transaction!; return [t.accountKind, t.accountLast4, t.cardLast4 ?? null]; };

  it('keeps both numbers and puts the payment on the bank account', () => {
    expect(account('Rs.500.00 spent using Debit Card XX1111 linked to A/c XX2222 at SHOP')).toEqual(['bank', '2222', '1111']);
  });

  it('leaves credit cards and single numbers as they were', () => {
    expect(account('Rs.500.00 spent on Credit Card XX1111 at SHOP')).toEqual(['card', '1111', null]);
    expect(account('Rs.500.00 spent on Debit Card XX1111 at SHOP')).toEqual(['card', '1111', null]);
    expect(account('Rs.500.00 debited from A/c XX2222 to SHOP')).toEqual(['bank', '2222', null]);
  });

  it('merges the card message and the account message of one payment', () => {
    const t = (id: string, accountLast4: string, cardLast4?: string) => ({ id, amountPaise: 100, direction: 'debit' as const, accountLast4, cardLast4, reference: null, occurredAt: '2026-11-20T05:00:00.000Z' });
    expect(dedupeTransactions([t('a', '2222', '1111'), t('b', '1111')])).toHaveLength(1);
    expect(dedupeTransactions([t('a', '2222', '1111'), t('b', '3333')])).toHaveLength(2);
  });
});
