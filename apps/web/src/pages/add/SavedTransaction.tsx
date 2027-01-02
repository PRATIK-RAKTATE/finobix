import { CheckCircle2 } from 'lucide-react';
import { FINOBIX_SECONDARY_BTN_CLASS } from '../../components/ui';
import type { ApiTransaction } from '../../lib/api';
import { categoryLabel, useCategoryList } from '../../lib/categories';
import { formatIstDateTime } from '../../lib/date';
import { formatSignedTxAmount } from '../../lib/money';

/** The payment that was just added, with a way to open and correct it. */
export function SavedTransaction({
  title,
  transaction: tx,
  onOpen,
}: {
  title: string;
  transaction: ApiTransaction;
  onOpen: () => void;
}) {
  useCategoryList(); // Names can arrive after the payment.
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[#42C251]/45 bg-[#42C251]/10 p-4 text-[var(--color-ink-primary)]">
      <div className="flex min-w-0 flex-1 basis-56 items-start gap-3">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-positive-text)]" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-xs font-medium text-[var(--color-ink-secondary)]">{title}</p>
          <p className="break-words text-sm font-semibold">
            <span className="font-num text-base">{formatSignedTxAmount(tx)}</span>
            {tx.counterparty ? ` · ${tx.counterparty}` : ''}
          </p>
          <p className="text-xs text-[var(--color-ink-secondary)]">
            {categoryLabel(tx.categoryId)} · {formatIstDateTime(tx.occurredAt)}
          </p>
        </div>
      </div>
      <button type="button" onClick={onOpen} className={`${FINOBIX_SECONDARY_BTN_CLASS} max-sm:h-[42px] max-sm:w-full`}>
        View or edit
      </button>
    </div>
  );
}
