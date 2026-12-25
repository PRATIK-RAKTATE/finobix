import { useSyncExternalStore } from 'react';
import { CATEGORIES } from '@finobix/constants';
import { api, type ApiCategoryOption } from './api';
import type { PaymentChannel } from '@finobix/contracts';
import type { ApiTransactionSource } from './api';

export interface CategoryMeta {
  id: string;
  label: string;
  color: string;
  badgeBg: string;
  badgeText: string;
}

const CATEGORY_COLORS: Record<string, { color: string; badgeBg: string; badgeText: string }> = {
  food: { color: '#f97316', badgeBg: 'bg-orange-100 dark:bg-orange-950/60', badgeText: 'text-orange-700 dark:text-orange-300' },
  groceries: { color: '#22c55e', badgeBg: 'bg-green-100 dark:bg-green-950/60', badgeText: 'text-green-700 dark:text-green-300' },
  shopping: { color: '#ec4899', badgeBg: 'bg-pink-100 dark:bg-pink-950/60', badgeText: 'text-pink-700 dark:text-pink-300' },
  transport: { color: '#0ea5e9', badgeBg: 'bg-sky-100 dark:bg-sky-950/60', badgeText: 'text-sky-700 dark:text-sky-300' },
  bills: { color: '#eab308', badgeBg: 'bg-amber-100 dark:bg-amber-950/60', badgeText: 'text-amber-700 dark:text-amber-300' },
  recharge: { color: '#8b5cf6', badgeBg: 'bg-violet-100 dark:bg-violet-950/60', badgeText: 'text-violet-700 dark:text-violet-300' },
  entertainment: { color: '#a855f7', badgeBg: 'bg-purple-100 dark:bg-purple-950/60', badgeText: 'text-purple-700 dark:text-purple-300' },
  health: { color: '#ef4444', badgeBg: 'bg-rose-100 dark:bg-rose-950/60', badgeText: 'text-rose-700 dark:text-rose-300' },
  emi: { color: '#6366f1', badgeBg: 'bg-indigo-100 dark:bg-indigo-950/60', badgeText: 'text-indigo-700 dark:text-indigo-300' },
  investment: { color: '#14b8a6', badgeBg: 'bg-teal-100 dark:bg-teal-950/60', badgeText: 'text-teal-700 dark:text-teal-300' },
  transfer: { color: '#3b82f6', badgeBg: 'bg-blue-100 dark:bg-blue-950/60', badgeText: 'text-blue-700 dark:text-blue-300' },
  cash: { color: '#64748b', badgeBg: 'bg-slate-200 dark:bg-slate-800', badgeText: 'text-slate-700 dark:text-slate-300' },
  salary: { color: '#10b981', badgeBg: 'bg-emerald-100 dark:bg-emerald-950/60', badgeText: 'text-emerald-700 dark:text-emerald-300' },
  income: { color: '#059669', badgeBg: 'bg-emerald-100 dark:bg-emerald-950/60', badgeText: 'text-emerald-700 dark:text-emerald-300' },
  uncategorized: { color: '#94a3b8', badgeBg: 'bg-slate-100 dark:bg-slate-800/80', badgeText: 'text-slate-600 dark:text-slate-400' },
};

// ── Live category list (admins can rename, add and disable categories) ──
// Starts with the built-in list so labels render before the first fetch.
let categoryList: ApiCategoryOption[] = CATEGORIES.map((c) => ({ id: c.id, label: c.label }));
/** Labels of every category ever seen, so disabled ones still show their name on old transactions. */
const knownLabels = new Map<string, string>(categoryList.map((c) => [c.id, c.label]));
const listeners = new Set<() => void>();

/** Fetches the current categories from the server and updates every component using them. */
export async function refreshCategories(): Promise<void> {
  try {
    const list = await api.getCategories();
    if (list.length === 0) return;
    categoryList = list;
    for (const c of list) knownLabels.set(c.id, c.label);
    listeners.forEach((l) => l());
  } catch {
    // Keep the current list; labels still render.
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Enabled categories for pickers and filters. */
export function useCategoryList(): ApiCategoryOption[] {
  return useSyncExternalStore(subscribe, () => categoryList);
}

export function categoryLabel(id: string): string {
  return knownLabels.get(id) ?? (id === 'uncategorized' ? 'Uncategorized' : id);
}

/** Palette for custom categories, chosen by id so a category keeps its colour. */
const CUSTOM_PALETTE = [
  { color: '#d946ef', badgeBg: 'bg-fuchsia-100 dark:bg-fuchsia-950/60', badgeText: 'text-fuchsia-700 dark:text-fuchsia-300' },
  { color: '#84cc16', badgeBg: 'bg-lime-100 dark:bg-lime-950/60', badgeText: 'text-lime-700 dark:text-lime-300' },
  { color: '#06b6d4', badgeBg: 'bg-cyan-100 dark:bg-cyan-950/60', badgeText: 'text-cyan-700 dark:text-cyan-300' },
  { color: '#f43f5e', badgeBg: 'bg-rose-100 dark:bg-rose-950/60', badgeText: 'text-rose-700 dark:text-rose-300' },
  { color: '#f59e0b', badgeBg: 'bg-amber-100 dark:bg-amber-950/60', badgeText: 'text-amber-700 dark:text-amber-300' },
];

export function getCategoryMeta(id: string): CategoryMeta {
  const custom = CUSTOM_PALETTE[[...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % CUSTOM_PALETTE.length]!;
  const palette = CATEGORY_COLORS[id] ?? custom;
  return {
    id,
    label: categoryLabel(id),
    ...palette,
  };
}

export const SOURCE_LABELS: Record<ApiTransactionSource, string> = {
  sms: 'SMS',
  email: 'Email',
  csv: 'CSV',
  manual: 'Manual',
  text: 'Text',
  image: 'Receipt',
  statement: 'Statement',
};

export const CHANNEL_LABELS: Record<PaymentChannel, string> = {
  upi: 'UPI',
  card: 'Card',
  netbanking: 'NetBanking',
  neft: 'NEFT',
  imps: 'IMPS',
  rtgs: 'RTGS',
  atm: 'ATM',
  autodebit: 'Auto-debit',
  other: 'Other',
};
