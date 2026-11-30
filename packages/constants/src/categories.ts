/**
 * Fixed starter categories (SOW module 7). The client still has to confirm
 * the final list; keep ids stable because stored transactions reference them.
 */
export const CATEGORIES = [
  { id: 'food', label: 'Food & Dining' },
  { id: 'groceries', label: 'Groceries' },
  { id: 'shopping', label: 'Shopping' },
  { id: 'transport', label: 'Transport & Fuel' },
  { id: 'bills', label: 'Bills & Utilities' },
  { id: 'recharge', label: 'Mobile & DTH Recharge' },
  { id: 'entertainment', label: 'Entertainment' },
  { id: 'health', label: 'Health' },
  { id: 'emi', label: 'EMI & Loans' },
  { id: 'investment', label: 'Investments' },
  { id: 'transfer', label: 'Transfers' },
  { id: 'cash', label: 'Cash Withdrawal' },
  { id: 'salary', label: 'Salary' },
  { id: 'income', label: 'Other Income' },
  { id: 'uncategorized', label: 'Uncategorized' },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]['id'];

export function categoryLabel(id: string): string {
  return CATEGORIES.find((c) => c.id === id)?.label ?? 'Uncategorized';
}
