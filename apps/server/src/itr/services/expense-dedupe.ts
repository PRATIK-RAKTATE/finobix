import type { Bill } from '../models.js';
import type { ExpenseDocumentType } from '../extraction.types.js';


export const DEDUPE_STATUSES: Bill['status'][] = ['extracted', 'needs_review', 'approved'];
const DAY_MS = 86_400_000;
const DATE_WINDOW_MS = 3 * DAY_MS;
const AMOUNT_TOLERANCE = 100;

export type DedupeItem = {
  _id: string;
  primaryMailbox?: boolean;
  status: Bill['status'];
  vendor: string;
  invoiceNumber: string | null;
  amount: number | null;
  /** invoice date (or email date) as epoch ms */
  date: number | null;
  documentType: ExpenseDocumentType | null;
  documentSource: Bill['documentSource'];
  emailDate: number;
};

export type DedupeGroup = { primaryId: string; duplicateIds: string[] };

const VENDOR_NOISE = new Set([
  'pvt', 'private', 'ltd', 'limited', 'llp', 'llc', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'the', 'plc', 'gmbh',
]);

export function normalizeVendor(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(word => word && !VENDOR_NOISE.has(word))
    .join('');
}

export function normalizeInvoiceNumber(value: string | null): string {
  const normalized = (value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return normalized.length >= 3 ? normalized : '';
}

function typeRank(type: ExpenseDocumentType | null) {
  if (type === 'tax_invoice') return 0;
  if (type === 'invoice') return 1;
  if (type === 'receipt') return 2;
  return 3;
}

/** Prefer the selected mailbox, then approved documents and stronger originals. */
export function comparePrimary(a: DedupeItem, b: DedupeItem): number {
  return Number(Boolean(b.primaryMailbox)) - Number(Boolean(a.primaryMailbox))
    || Number(b.status === 'approved') - Number(a.status === 'approved')
    || typeRank(a.documentType) - typeRank(b.documentType)
    || Number(a.documentSource !== 'attachment') - Number(b.documentSource !== 'attachment')
    || a.emailDate - b.emailDate
    || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0);
}

class UnionFind {
  private readonly parent = new Map<string, string>();
  private readonly invoice = new Map<string, string>();

  add(id: string, invoice: string) {
    if (invoice) this.invoice.set(id, invoice);
  }
  find(id: string): string {
    let root = id;
    while (this.parent.has(root) && this.parent.get(root) !== root) root = this.parent.get(root)!;
    let node = id;
    while (node !== root) {
      const next = this.parent.get(node) ?? root;
      this.parent.set(node, root);
      node = next;
    }
    return root;
  }
  union(a: string, b: string) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    const ia = this.invoice.get(ra);
    const ib = this.invoice.get(rb);
    if (ia && ib && ia !== ib) return;
    this.parent.set(rb, ra);
    if (!ia && ib) this.invoice.set(ra, ib);
  }
}

/**
 * Pure grouping. Key A: vendor + invoice number. Key B: vendor + amount (±1) + date within 3 days.
 * Approved items are never duplicates: they are the primary of their group, and when a group holds
 * several approved items only the best one keeps the group and the others stay standalone.
 */
export function groupDuplicateItems(items: DedupeItem[]): DedupeGroup[] {
  const eligible = items.filter(item => DEDUPE_STATUSES.includes(item.status) && normalizeVendor(item.vendor));
  const uf = new UnionFind();
  const byInvoice = new Map<string, string>();
  const byVendor = new Map<string, DedupeItem[]>();

  for (const item of eligible) {
    const vendor = normalizeVendor(item.vendor);
    const invoice = normalizeInvoiceNumber(item.invoiceNumber);
    uf.add(item._id, invoice);
    if (invoice) {
      const key = `${vendor}|${invoice}`;
      const first = byInvoice.get(key);
      if (first) uf.union(first, item._id);
      else byInvoice.set(key, item._id);
    }
    if (item.amount !== null && item.date !== null) {
      const list = byVendor.get(vendor) ?? [];
      list.push(item);
      byVendor.set(vendor, list);
    }
  }

  for (const list of byVendor.values()) {
    list.sort((a, b) => a.amount! - b.amount!);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length && list[j].amount! - list[i].amount! <= AMOUNT_TOLERANCE; j += 1) {
        if (Math.abs(list[i].date! - list[j].date!) <= DATE_WINDOW_MS) uf.union(list[i]._id, list[j]._id);
      }
    }
  }

  const groups = new Map<string, DedupeItem[]>();
  for (const item of eligible) {
    const root = uf.find(item._id);
    const members = groups.get(root) ?? [];
    members.push(item);
    groups.set(root, members);
  }

  const result: DedupeGroup[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    members.sort(comparePrimary);
    const [primary, ...rest] = members;
    const duplicateIds = rest.filter(item => item.status !== 'approved').map(item => item._id);
    if (duplicateIds.length) result.push({ primaryId: primary._id, duplicateIds });
  }
  return result;
}

