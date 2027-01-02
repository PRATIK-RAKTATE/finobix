import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router';
import { FileText, ImagePlus, PenLine } from 'lucide-react';
import { PageHeader } from '../components/ui';
import { ManualEntry } from './add/ManualEntry';
import { PasteText } from './add/PasteText';
import { ReceiptUpload } from './add/ReceiptUpload';
import { RecentCaptures } from './add/RecentCaptures';

const TABS = [
  { id: 'manual', label: 'Manual entry', icon: PenLine },
  { id: 'receipt', label: 'Upload receipt', icon: ImagePlus },
  { id: 'text', label: 'Paste text', icon: FileText },
] as const;

type AddTab = (typeof TABS)[number]['id'];

export function AddPage() {
  const [params, setParams] = useSearchParams();
  const tab: AddTab = TABS.find((t) => t.id === params.get('tab'))?.id ?? 'manual';
  const tabRefs = useRef<Partial<Record<AddTab, HTMLButtonElement | null>>>({});
  const focusAmount = useRef(false);

  const openTab = (id: AddTab) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id === 'manual') next.delete('tab');
        else next.set('tab', id);
        return next;
      },
      { replace: true },
    );
  };

  const enterManually = () => {
    focusAmount.current = true;
    openTab('manual');
  };

  useEffect(() => {
    if (tab !== 'manual' || !focusAmount.current) return;
    focusAmount.current = false;
    document.getElementById('manual-amount')?.focus();
  }, [tab]);

  const handleTabKey = (e: KeyboardEvent) => {
    const index = TABS.findIndex((t) => t.id === tab);
    const target = {
      ArrowRight: (index + 1) % TABS.length,
      ArrowLeft: (index + TABS.length - 1) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    }[e.key];
    if (target === undefined) return;
    e.preventDefault();
    const { id } = TABS[target]!;
    openTab(id);
    tabRefs.current[id]?.focus();
  };

  return (
    <div className="finobix-page-in mx-auto w-full max-w-3xl space-y-5 sm:space-y-6">
      <PageHeader
        eyebrow="New entry"
        title="Add transaction"
        subtitle="Type it in, upload a receipt, or paste a bank message"
      />

      <div
        role="tablist"
        aria-label="How to add a transaction"
        onKeyDown={handleTabKey}
        className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--color-surface-pill)] p-1.5 sm:inline-grid sm:gap-1.5"
      >
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            ref={(el) => {
              tabRefs.current[id] = el;
            }}
            id={`add-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={`add-panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => openTab(id)}
            className={`flex h-[54px] flex-col items-center justify-center gap-1 whitespace-nowrap rounded-[6px] px-1 text-[11px] font-semibold uppercase tracking-[0.02em] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] sm:h-[38px] sm:flex-row sm:gap-2 sm:px-4 sm:text-xs sm:tracking-[0.04em] ${
              tab === id
                ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                : 'text-[var(--color-ink-secondary)] hover:text-[var(--color-ink-primary)]'
            }`}
          >
            <Icon className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      {/* All panels stay mounted, so switching tabs keeps what was typed. */}
      <div role="tabpanel" id="add-panel-manual" aria-labelledby="add-tab-manual" hidden={tab !== 'manual'}>
        <ManualEntry />
      </div>
      <div role="tabpanel" id="add-panel-receipt" aria-labelledby="add-tab-receipt" hidden={tab !== 'receipt'}>
        <ReceiptUpload active={tab === 'receipt'} onEnterManually={enterManually} />
      </div>
      <div role="tabpanel" id="add-panel-text" aria-labelledby="add-tab-text" hidden={tab !== 'text'}>
        <PasteText onEnterManually={enterManually} />
      </div>

      {tab !== 'manual' ? <RecentCaptures /> : null}
    </div>
  );
}
