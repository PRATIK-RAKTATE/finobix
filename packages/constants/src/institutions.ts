/**
 * Banks / card issuers and the SMS sender-id fragments they use.
 *
 * Indian commercial SMS senders look like "VM-HDFCBK", "AX-ICICIT-S" or
 * "JD-SBIUPI": a 2-letter operator/circle prefix, a 6-character header and,
 * since 2025 TRAI rules, an optional "-S/-T/-P/-G" suffix. We match on the
 * header part only.
 *
 * This is the starting launch list; the client confirms the final one.
 */
export interface Institution {
  code: string;
  name: string;
  senderHeaders: readonly string[];
  /**
   * Domains the bank sends mail from. Only domains checked to exist and accept mail are listed; `.bank.in` names
   * can be registered by regulated banks only.
   */
  emailDomains: readonly string[];
}

export const INSTITUTIONS: readonly Institution[] = [
  { code: 'HDFC', name: 'HDFC Bank', senderHeaders: ['HDFCBK', 'HDFCBN', 'HDFCCC'], emailDomains: ['hdfcbank.net', 'hdfcbank.com', 'hdfcbank.bank.in', 'hdfc.bank.in'] },
  { code: 'ICICI', name: 'ICICI Bank', senderHeaders: ['ICICIB', 'ICICIT', 'ICICIO'], emailDomains: ['icicibank.com', 'icici.bank.in'] },
  { code: 'SBI', name: 'State Bank of India', senderHeaders: ['SBIINB', 'SBIUPI', 'SBIPSG', 'ATMSBI', 'CBSSBI', 'SBICRD'], emailDomains: ['sbi.co.in', 'onlinesbi.sbi', 'sbicard.com', 'sbi.bank.in'] },
  { code: 'AXIS', name: 'Axis Bank', senderHeaders: ['AXISBK', 'AXISCC', 'AXISMR'], emailDomains: ['axisbank.com', 'axis.bank.in'] },
  { code: 'KOTAK', name: 'Kotak Mahindra Bank', senderHeaders: ['KOTAKB', 'KOTAKM'], emailDomains: ['kotak.com', 'kotak.bank.in'] },
  { code: 'PNB', name: 'Punjab National Bank', senderHeaders: ['PNBSMS', 'PNBBNK'], emailDomains: ['pnb.co.in', 'pnb.bank.in'] },
  { code: 'BOB', name: 'Bank of Baroda', senderHeaders: ['BOBTXN', 'BOBSMS', 'BARODA'], emailDomains: ['bankofbaroda.com', 'bankofbaroda.co.in', 'bankofbaroda.bank.in'] },
  { code: 'IDFC', name: 'IDFC FIRST Bank', senderHeaders: ['IDFCFB', 'IDFCBK'], emailDomains: ['idfcfirstbank.com', 'idfcfirst.bank.in'] },
  { code: 'YES', name: 'Yes Bank', senderHeaders: ['YESBNK', 'YESBK'], emailDomains: ['yesbank.in', 'yes.bank.in'] },
  { code: 'INDUS', name: 'IndusInd Bank', senderHeaders: ['INDUSB', 'INDUSL'], emailDomains: ['indusind.com', 'indusind.bank.in'] },
  { code: 'CANARA', name: 'Canara Bank', senderHeaders: ['CANBNK', 'CNRBNK'], emailDomains: ['canarabank.com', 'canarabank.in'] },
  { code: 'UNION', name: 'Union Bank of India', senderHeaders: ['UNIONB', 'UBOI'], emailDomains: ['unionbankofindia.co.in', 'unionbankofindia.bank.in'] },
  { code: 'BOM', name: 'Bank of Maharashtra', senderHeaders: ['MAHABK', 'MAHABN'], emailDomains: ['mahabank.co.in', 'mahabank.bank.in'] },
  { code: 'IPPB', name: 'India Post Payments Bank', senderHeaders: ['IPBMSG', 'IPPBNK', 'IPPBMS'], emailDomains: ['ippbonline.com', 'ippbonline.bank.in'] },
  { code: 'DOP', name: 'India Post (Post Office Savings)', senderHeaders: ['DOPBNK', 'INDPST'], emailDomains: ['indiapost.gov.in'] },
  { code: 'FEDERAL', name: 'Federal Bank', senderHeaders: ['FEDBNK', 'FEDFIB'], emailDomains: ['federalbank.co.in', 'federal.bank.in'] },
  // SMS headers are still missing for the banks below: add them from real samples, never from a guess.
  { code: 'AMEX', name: 'American Express', senderHeaders: [], emailDomains: ['americanexpress.com', 'aexp.com'] },
  { code: 'RBL', name: 'RBL Bank', senderHeaders: [], emailDomains: ['rblbank.com', 'rbl.bank.in'] },
  { code: 'HSBC', name: 'HSBC', senderHeaders: [], emailDomains: ['hsbc.co.in', 'hsbc.bank.in'] },
  { code: 'SCB', name: 'Standard Chartered', senderHeaders: [], emailDomains: ['sc.com', 'standardchartered.com'] },
  { code: 'AU', name: 'AU Small Finance Bank', senderHeaders: [], emailDomains: ['aubank.in', 'au.bank.in'] },
  { code: 'IDBI', name: 'IDBI Bank', senderHeaders: [], emailDomains: ['idbi.co.in', 'idbibank.co.in', 'idbi.bank.in'] },
];

export function institutionName(code: string): string {
  return INSTITUTIONS.find((i) => i.code === code)?.name ?? code;
}
