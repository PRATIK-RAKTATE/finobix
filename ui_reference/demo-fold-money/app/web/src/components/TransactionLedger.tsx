'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowLeft,
  ArrowRight,
  ArrowUpCircle,
  ArrowUpDown,
  Bookmark,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  Download,
  EyeOff,
  FileSpreadsheet,
  FileText,
  Flame,
  Landmark,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Store,
  Tag,
  Upload,
} from 'lucide-react';
import { useAppStore } from '@/lib/api/store';
import type { BankId, Transaction, TransactionFilters } from '@/lib/api/types';
import { formatINR } from '@/lib/api/mockData';
import { BankEmblem, TagCategoryIcon } from './Icons';
import { SimpleDropdown } from './SimpleDropdown';
import { TagPickerPopover } from './TagPickerPopover';

const ROLLING_HINTS = [
  'Search transactions',
  'Try "Coffee" or "QuickBite"',
  'Filter by "SUBSCRIPTION"',
  'Search amount like "500"',
  'Try "ShopHub" or "Medical"',
];

const DEFAULT_FILTERS: TransactionFilters = {
  query: '',
  sort: 'newest',
  timeRange: 'all',
  bankId: 'all',
  incomingOnly: false,
  outgoingOnly: false,
  bookmarkedOnly: false,
  excludedOnly: false,
  untaggedOnly: false,
  noMerchantOnly: false,
};

interface TransactionLedgerProps {
  mode: 'full' | 'credit-card';
  sourceTransactions: Transaction[];
  initialUntagged?: boolean;
  initialTxId?: string | null;
}

export function TransactionLedger({
  mode,
  sourceTransactions,
  initialUntagged = false,
  initialTxId = null,
}: TransactionLedgerProps) {
  const {
    hydrated,
    hideData,
    banks,
    txnOnboardingDone,
    completeTxnOnboarding,
    updateTransactionTag,
    updateTransactionMerchant,
    toggleTransactionBookmark,
    toggleTransactionExcluded,
    updateTransactionNotes,
    bulkUpdateTransactions,
  } = useAppStore();

  const [filters, setFilters] = useState<TransactionFilters>({
    ...DEFAULT_FILTERS,
    untaggedOnly: initialUntagged,
  });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeTxId, setActiveTxId] = useState<string | null>(initialTxId);
  const [expandedDetail, setExpandedDetail] = useState(false);
  const [openTagRowId, setOpenTagRowId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [bulkTagOpen, setBulkTagOpen] = useState(false);
  const [bulkMerchantEditing, setBulkMerchantEditing] = useState(false);
  const [bulkMerchantDraft, setBulkMerchantDraft] = useState('');
  const [editingMerchant, setEditingMerchant] = useState(false);
  const [merchantDraft, setMerchantDraft] = useState('');
  const [propQuery, setPropQuery] = useState('');
  const [copiedNarration, setCopiedNarration] = useState(false);

  useEffect(() => {
    if (initialTxId) setActiveTxId(initialTxId);
  }, [initialTxId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (expandedDetail) {
          setExpandedDetail(false);
        } else if (activeTxId) {
          setActiveTxId(null);
        }
        setExportOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTxId, expandedDetail]);

  const bankById = useMemo(
    () => Object.fromEntries(banks.map((b) => [b.id, b])),
    [banks]
  );

  const untaggedCount = useMemo(
    () => sourceTransactions.filter((t) => !t.tag).length,
    [sourceTransactions]
  );
  const noMerchantCount = useMemo(
    () => sourceTransactions.filter((t) => !t.merchant.trim()).length,
    [sourceTransactions]
  );

  const filtered = useMemo(() => {
    const q = filters.query.trim().toLowerCase();
    const list = sourceTransactions.filter((t) => {
      if (mode === 'full') {
        if (filters.bankId !== 'all' && t.bankId !== filters.bankId) return false;
        if (filters.incomingOnly && t.type !== 'INCOMING') return false;
        if (filters.outgoingOnly && t.type !== 'OUTGOING') return false;
        if (filters.bookmarkedOnly && !t.bookmarked) return false;
        if (filters.excludedOnly && !t.excludedFromCashFlow) return false;
        if (filters.untaggedOnly && t.tag !== null) return false;
        if (filters.noMerchantOnly && t.merchant.trim() !== '') return false;
        if (filters.timeRange === 'week') {
          if (!t.timestamp.startsWith('2026-11-2')) return false;
        } else if (filters.timeRange === 'month') {
          if (t.monthKey !== '2026-11') return false;
        }
        if (q) {
          const m = (hideData ? t.maskedMerchant : t.merchant).toLowerCase();
          const tag = (t.tag ?? '').toLowerCase();
          const amt = String(hideData ? t.maskedAmount : t.amount);
          if (!m.includes(q) && !tag.includes(q) && !amt.includes(q)) return false;
        }
      }
      return true;
    });
    return [...list].sort((a, b) => {
      const diff = new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
      return filters.sort === 'newest' ? -diff : diff;
    });
  }, [sourceTransactions, filters, mode, hideData]);

  const groupedMonths = useMemo(() => {
    const map = new Map<string, { heading: string; items: Transaction[] }>();
    for (const t of filtered) {
      if (!map.has(t.monthKey)) {
        map.set(t.monthKey, { heading: t.monthHeading, items: [] });
      }
      map.get(t.monthKey)!.items.push(t);
    }
    return [...map.entries()];
  }, [filtered]);

  const activeTx = useMemo(
    () => sourceTransactions.find((t) => t.id === activeTxId) ?? null,
    [sourceTransactions, activeTxId]
  );

  const activeIndex = useMemo(
    () => (activeTx ? filtered.findIndex((t) => t.id === activeTx.id) : -1),
    [filtered, activeTx]
  );

  const hasActiveFilters =
    filters.query !== '' ||
    filters.sort !== 'newest' ||
    filters.timeRange !== 'all' ||
    filters.bankId !== 'all' ||
    filters.incomingOnly ||
    filters.outgoingOnly ||
    filters.bookmarkedOnly ||
    filters.excludedOnly ||
    filters.untaggedOnly ||
    filters.noMerchantOnly;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const selectedSum = useMemo(() => {
    return filtered
      .filter((t) => selectedIds.includes(t.id))
      .reduce((acc, t) => {
        const val = hideData ? t.maskedAmount : t.amount;
        return acc + (t.type === 'INCOMING' ? val : -val);
      }, 0);
  }, [filtered, selectedIds, hideData]);

  const exportCsv = () => {
    const rows = [
      ['Date', 'Merchant', 'Type', 'Amount', 'Tag', 'Account', 'Excluded', 'Bookmarked'],
      ...filtered.map((t) => [
        t.fullDateLabel,
        hideData ? t.maskedMerchant : t.merchant,
        t.type,
        String(hideData ? t.maskedAmount : t.amount),
        t.tag ?? '',
        bankById[t.bankId]?.shortName ?? t.accountMask,
        String(t.excludedFromCashFlow),
        String(t.bookmarked),
      ]),
    ];
    const csv = rows.map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kova-transactions.csv';
    a.click();
    URL.revokeObjectURL(url);
    setExportOpen(false);
  };

  const showSideColumn = selectedIds.length > 0 || Boolean(activeTx);

  return (
    <div className="relative">
      {/* First-visit Export Tooltip Modal on /transactions */}
      {mode === 'full' && hydrated && !txnOnboardingDone && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Export Transactions Tip"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#20294C]/35 backdrop-blur-[5px] p-4"
        >
          <div className="w-[412px] rounded-[16px] bg-white shadow-card p-[24px] flex flex-col items-center text-center">
            <div className="mb-[18px] w-[200px] rounded-[10px] border border-[#DDDFE9] bg-white shadow-subtle overflow-hidden text-left">
              <div className="px-[12px] py-[8px] border-b border-[#DDDFE9] flex items-center gap-[6px] text-[13px] font-semibold text-[#20294C]">
                <Upload className="w-[14px] h-[14px]" />
                <span>Export</span>
              </div>
              <div className="px-[12px] py-[7px] border-b border-[#DDDFE9] text-[12px] font-semibold text-[#20294C]">
                .CSV
              </div>
              <div className="px-[12px] py-[7px] border-b border-[#DDDFE9] text-[12px] text-[#979DB5] flex justify-between">
                <span>.XLS</span>
                <span className="text-[10px]">COMING SOON</span>
              </div>
              <div className="px-[12px] py-[7px] text-[12px] text-[#979DB5] flex justify-between">
                <span>.PDF</span>
                <span className="text-[10px]">COMING SOON</span>
              </div>
            </div>

            <div className="text-[11px] font-semibold uppercase tracking-[0.56px] text-[#676B89] mb-[6px]">
              EXPORT TRANSACTIONS
            </div>
            <p className="text-[15px] leading-[22px] text-[#20294C] mb-[20px]">
              Filter, search, select and export your transactions for analysis, backup, or just memories.
            </p>
            <button
              type="button"
              onClick={completeTxnOnboarding}
              className="h-[46px] px-[24px] rounded-[8px] border border-[#C7CBDB] bg-white shadow-control text-[13px] font-bold uppercase tracking-[0.56px] text-[#0A2D67] hover:border-[#375390] flex items-center gap-[6px]"
            >
              <Flame className="w-[15px] h-[15px]" />
              GOT IT!
            </button>
          </div>
        </div>
      )}

      {/* Main Split Container */}
      <div
        className={`grid gap-[20px] items-start ${
          expandedDetail && activeTx
            ? 'grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)]'
            : showSideColumn
              ? 'grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px]'
              : 'grid-cols-1'
        }`}
      >
        {/* Left Ledger Card */}
        <section
          aria-label="Transactions Ledger"
          className={`rounded-[16px] border border-[#C7CBDB] bg-[rgba(230,231,238,0.5)] min-w-0 ${
            mode === 'full' ? 'mt-[52px] p-[24px]' : 'p-[16px]'
          }`}
        >
          {/* Toolbar (full mode only) */}
          {mode === 'full' && (
            <div className="mb-[14px] space-y-[10px]">
              {/* Search Bar */}
              <div className="relative">
                <Search className="w-[17px] h-[17px] text-[#979DB5] absolute left-[14px] top-1/2 -translate-y-1/2 pointer-events-none z-10" />
                <input
                  type="search"
                  value={filters.query}
                  onChange={(e) =>
                    setFilters((f) => ({ ...f, query: e.target.value }))
                  }
                  placeholder="Search transactions"
                  aria-label="Search transactions"
                  className="w-full h-[46px] rounded-[8px] border border-[#C7CBDB] bg-white pl-[42px] pr-[16px] text-[17px] text-[#20294C] placeholder:opacity-0 focus:border-[#375390]"
                />
                {filters.query === '' && (
                  <div className="placeholders-wrapper absolute left-[42px] right-[16px] top-[11px] text-[17px] leading-[24px] text-[#979DB5]">
                    {ROLLING_HINTS.map((hint) => (
                      <div key={hint}>{hint}</div>
                    ))}
                  </div>
                )}
              </div>

              {/* Filter Chips Row */}
              {!expandedDetail && (
                <div className="flex flex-wrap items-center justify-between gap-[8px]">
                  <div className="flex flex-wrap items-center gap-[6px]">
                    <SimpleDropdown
                      ariaLabel="Sort transactions"
                      value={filters.sort}
                      onChange={(v) =>
                        setFilters((f) => ({ ...f, sort: v as 'newest' | 'oldest' }))
                      }
                      prefixIcon={<ArrowUpDown className="w-[14px] h-[14px]" />}
                      menuWidthClass="w-[170px]"
                      align="left"
                      options={[
                        { value: 'newest', label: 'Newest first' },
                        { value: 'oldest', label: 'Oldest first' },
                      ]}
                    />

                    <SimpleDropdown
                      ariaLabel="Filter by time"
                      value={filters.timeRange}
                      onChange={(v) =>
                        setFilters((f) => ({
                          ...f,
                          timeRange: v as TransactionFilters['timeRange'],
                        }))
                      }
                      prefixIcon={<Calendar className="w-[14px] h-[14px]" />}
                      menuWidthClass="w-[168px]"
                      align="left"
                      options={[
                        { value: 'all', label: 'All time' },
                        { value: 'week', label: 'This week' },
                        { value: 'month', label: 'This month' },
                        { value: 'year', label: 'This year' },
                      ]}
                    />

                    <SimpleDropdown
                      ariaLabel="Filter by bank"
                      value={filters.bankId}
                      onChange={(v) =>
                        setFilters((f) => ({ ...f, bankId: v as 'all' | BankId }))
                      }
                      prefixIcon={<Landmark className="w-[14px] h-[14px]" />}
                      menuWidthClass="w-[216px]"
                      align="left"
                      options={[
                        { value: 'all', label: 'All banks' },
                        ...banks.map((b) => ({
                          value: b.id,
                          label: b.shortName,
                          subLabel: b.accountNumber,
                        })),
                      ]}
                    />

                    <div className="inline-flex items-center rounded-[8px] border border-[#C7CBDB] bg-white overflow-hidden">
                      {[
                        {
                          key: 'incomingOnly' as const,
                          label: 'Incoming',
                          icon: ArrowDownCircle,
                        },
                        {
                          key: 'outgoingOnly' as const,
                          label: 'Outgoing',
                          icon: ArrowUpCircle,
                        },
                        {
                          key: 'bookmarkedOnly' as const,
                          label: 'Bookmarked',
                          icon: Bookmark,
                        },
                        {
                          key: 'excludedOnly' as const,
                          label: 'Excluded from cash flow',
                          icon: EyeOff,
                        },
                      ].map((btn) => {
                        const Icon = btn.icon;
                        const active = filters[btn.key];
                        return (
                          <button
                            key={btn.key}
                            type="button"
                            aria-label={btn.label}
                            aria-pressed={active}
                            title={btn.label}
                            onClick={() =>
                              setFilters((f) => ({ ...f, [btn.key]: !f[btn.key] }))
                            }
                            className={`w-[36px] h-[34px] flex items-center justify-center border-r last:border-r-0 border-[#DDDFE9] transition ${
                              active
                                ? 'bg-[#20294C] text-white'
                                : 'bg-white text-[#20294C] hover:bg-[#F0F1F5]'
                            }`}
                          >
                            <Icon className="w-[15px] h-[15px]" strokeWidth={1.8} />
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        setFilters((f) => ({ ...f, untaggedOnly: !f.untaggedOnly }))
                      }
                      className={`h-[34px] px-[10px] rounded-[8px] border text-[14px] font-medium flex items-center gap-[6px] transition ${
                        filters.untaggedOnly
                          ? 'bg-[#20294C] text-white border-[#20294C]'
                          : 'bg-white text-[#20294C] border-[#C7CBDB] hover:border-[#375390]'
                      }`}
                    >
                      <Tag className="w-[14px] h-[14px]" />
                      <span>Untagged</span>
                      <span className="px-[7px] py-[1px] rounded-[9999px] bg-[#20294C] text-white text-[10px] font-bold">
                        {untaggedCount}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setFilters((f) => ({ ...f, noMerchantOnly: !f.noMerchantOnly }))
                      }
                      className={`h-[34px] px-[10px] rounded-[8px] border text-[14px] font-medium flex items-center gap-[6px] transition ${
                        filters.noMerchantOnly
                          ? 'bg-[#20294C] text-white border-[#20294C]'
                          : 'bg-white text-[#20294C] border-[#C7CBDB] hover:border-[#375390]'
                      }`}
                    >
                      <Store className="w-[14px] h-[14px]" />
                      <span>No Merchant</span>
                      <span className="px-[7px] py-[1px] rounded-[9999px] bg-[#20294C] text-white text-[10px] font-bold">
                        {noMerchantCount}
                      </span>
                    </button>
                  </div>

                  <div className="flex items-center gap-[8px]">
                    <button
                      type="button"
                      disabled={!hasActiveFilters}
                      onClick={() => setFilters(DEFAULT_FILTERS)}
                      className={`h-[34px] px-[12px] rounded-[8px] border text-[14px] font-medium flex items-center gap-[6px] transition ${
                        hasActiveFilters
                          ? 'bg-white text-[#20294C] border-[#C7CBDB] hover:border-[#375390]'
                          : 'bg-[#F0F1F5] text-[#979DB5] border-[#DDDFE9] cursor-default'
                      }`}
                    >
                      <RotateCcw className="w-[14px] h-[14px]" />
                      <span>Reset filters</span>
                    </button>

                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setExportOpen((o) => !o)}
                        className="h-[34px] px-[12px] rounded-[8px] border border-[#C7CBDB] bg-white text-[14px] font-medium text-[#20294C] hover:border-[#375390] flex items-center gap-[6px] transition"
                      >
                        <Upload className="w-[14px] h-[14px]" />
                        <span>Export</span>
                      </button>

                      {exportOpen && (
                        <div className="absolute right-0 mt-[6px] w-[210px] rounded-[8px] border border-[#C7CBDB] bg-white shadow-popover z-40 overflow-hidden">
                          <div className="px-[14px] py-[9px] border-b border-[#DDDFE9] text-[12px] text-[#676B89]">
                            {filtered.length} transactions
                          </div>
                          <button
                            type="button"
                            onClick={exportCsv}
                            className="w-full px-[14px] py-[10px] text-left text-[13px] font-semibold text-[#20294C] hover:bg-[#F0F1F5] border-b border-[#DDDFE9] flex items-center gap-[8px]"
                          >
                            <Download className="w-[14px] h-[14px]" />
                            <span>.CSV</span>
                          </button>
                          <div className="px-[14px] py-[10px] border-b border-[#DDDFE9] text-[13px] text-[#979DB5] flex items-center justify-between">
                            <span className="flex items-center gap-[8px]">
                              <FileSpreadsheet className="w-[14px] h-[14px]" />
                              .XLS
                            </span>
                            <span className="text-[10px] tracking-[0.4px]">COMING SOON</span>
                          </div>
                          <div className="px-[14px] py-[10px] text-[13px] text-[#979DB5] flex items-center justify-between">
                            <span className="flex items-center gap-[8px]">
                              <FileText className="w-[14px] h-[14px]" />
                              .PDF
                            </span>
                            <span className="text-[10px] tracking-[0.4px]">COMING SOON</span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Month-Grouped Transactions Table */}
          {groupedMonths.length === 0 ? (
            <div className="rounded-[12px] border border-[#DDDFE9] bg-white py-[56px] text-center">
              <p className="text-[16px] font-medium text-[#20294C] mb-[8px]">
                No transactions match your current filters
              </p>
              <button
                type="button"
                onClick={() => setFilters(DEFAULT_FILTERS)}
                className="text-[14px] font-semibold text-[#0A2D67] hover:underline"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="space-y-[16px]">
              {groupedMonths.map(([monthKey, group]) => (
                <section key={monthKey}>
                  <h3 className="px-[16px] py-[14px] text-[14px] leading-[20px] font-normal text-[#676B89]">
                    {group.heading}
                  </h3>

                  <div className="rounded-[12px] border border-[#DDDFE9] bg-white overflow-x-auto lg:overflow-visible">
                    <table className="w-full border-collapse">
                      <thead className="sr-only">
                        <tr>
                          <th>Select</th>
                          <th>Date</th>
                          <th>Amount</th>
                          {!expandedDetail && <th>Merchant</th>}
                          {!expandedDetail && <th>Tag</th>}
                          {!expandedDetail && <th>Bank</th>}
                          <th>Details</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.items.map((tx) => {
                          const isSelected = selectedIds.includes(tx.id);
                          const isActive = activeTxId === tx.id;
                          const bank = bankById[tx.bankId];
                          const isIncoming = tx.type === 'INCOMING';
                          const merchant = hideData ? tx.maskedMerchant : tx.merchant;
                          const amt = hideData ? tx.maskedAmount : tx.amount;

                          return (
                            <tr
                              key={tx.id}
                              onClick={() => {
                                setActiveTxId(tx.id);
                                setEditingMerchant(false);
                              }}
                              className={`h-[72px] border-b last:border-b-0 border-[#DDDFE9] cursor-pointer transition ${
                                isActive
                                  ? 'bg-[rgba(230,231,238,0.7)]'
                                  : isSelected
                                    ? 'bg-[#F0F1F5]'
                                    : 'hover:bg-[#F0F1F5]'
                              }`}
                            >
                              {/* Checkbox */}
                              <td
                                className="w-[46px] pl-[16px] pr-[6px]"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <label className="inline-flex items-center justify-center w-[22px] h-[22px] cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() => toggleSelect(tx.id)}
                                    aria-label={`Select transaction ${merchant}`}
                                    className="sr-only"
                                  />
                                  <span
                                    className={`w-[18px] h-[18px] rounded-[4px] border flex items-center justify-center transition ${
                                      isSelected
                                        ? 'bg-[#20294C] border-[#20294C] text-white'
                                        : 'bg-white border-[#C7CBDB]'
                                    }`}
                                  >
                                    {isSelected && <Check className="w-[12px] h-[12px]" strokeWidth={3} />}
                                  </span>
                                </label>
                              </td>

                              {/* Date & Time */}
                              <td className="w-[90px] pr-[10px]">
                                <div className="text-[14px] leading-[18px] text-[#20294C]">
                                  {tx.displayDate}
                                </div>
                                {tx.displayTime && (
                                  <div className="text-[10px] leading-[15px] text-[#676B89]">
                                    {tx.displayTime}
                                  </div>
                                )}
                              </td>

                              {/* Amount */}
                              <td className="w-[130px] pr-[10px]">
                                <div className="font-num text-[17px] leading-[24px] font-semibold text-[#20294C] flex items-baseline gap-[2px]">
                                  <span className="text-[14px] font-normal text-[#676B89] mr-[2px]">
                                    {isIncoming ? '+' : '−'}
                                  </span>
                                  <span className="text-[10px] text-[#676B89] align-top">₹</span>
                                  <span>{formatINR(amt)}</span>
                                </div>
                              </td>

                              {/* Merchant */}
                              {!expandedDetail && (
                                <td className="pr-[12px] text-[16px] text-[#676B89]">
                                  <span className="truncate block max-w-[140px] lg:max-w-[200px] xl:max-w-[260px]">
                                    {merchant}
                                  </span>
                                </td>
                              )}

                              {/* Tag */}
                              {!expandedDetail && (
                                <td
                                  className="w-[175px] xl:w-[210px] pr-[10px]"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="relative inline-block">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setOpenTagRowId(openTagRowId === tx.id ? null : tx.id)
                                      }
                                      className="h-[34px] px-[10px] rounded-[4px] bg-[#F0F1F5] hover:bg-[#DDDFE9] text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] text-[#20294C] inline-flex items-center gap-[6px] transition whitespace-nowrap"
                                    >
                                      <TagCategoryIcon tag={tx.tag} />
                                      <span>{tx.tag ?? 'UNTAGGED'}</span>
                                    </button>
                                    {openTagRowId === tx.id && (
                                      <TagPickerPopover
                                        currentTag={tx.tag}
                                        onSelect={(tag) => updateTransactionTag(tx.id, tag)}
                                        onClose={() => setOpenTagRowId(null)}
                                      />
                                    )}
                                  </div>
                                </td>
                              )}

                              {/* Bank emblem + flags */}
                              {!expandedDetail && mode === 'full' && (
                                <td className="w-[80px] pr-[10px]">
                                  <div className="flex items-center gap-[10px]">
                                    {bank && (
                                      <BankEmblem
                                        glyph={bank.badgeGlyph}
                                        bg={bank.badgeBg}
                                        size={20}
                                      />
                                    )}
                                    {tx.bookmarked && (
                                      <Bookmark className="w-[15px] h-[15px] fill-[#20294C] text-[#20294C]" />
                                    )}
                                    {tx.excludedFromCashFlow && (
                                      <EyeOff className="w-[15px] h-[15px] text-[#20294C]" />
                                    )}
                                  </div>
                                </td>
                              )}

                              {/* Details toggle */}
                              <td
                                className="w-[44px] pr-[14px] text-right"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveTxId(isActive ? null : tx.id);
                                }}
                              >
                                <button
                                  type="button"
                                  aria-label="Toggle details panel"
                                  className="w-[24px] h-[24px] inline-flex items-center justify-center text-[#20294C] hover:text-[#0A2D67]"
                                >
                                  {isActive ? (
                                    <Play className="w-[12px] h-[12px] fill-[#20294C]" />
                                  ) : (
                                    <span className="sr-only">Toggle details panel</span>
                                  )}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))}
            </div>
          )}
        </section>

        {/* Right Column: Bulk Selection Panel OR Slide-Over Details Panel */}
        {selectedIds.length > 0 && !activeTx && (
          <aside
            aria-label="Bulk actions"
            className="rounded-[16px] border border-[#C7CBDB] bg-[#E6E7EE]/55 p-[20px] flex flex-col items-center gap-[14px] sticky top-[24px]"
          >
            <div className="px-[16px] py-[5px] rounded-full bg-[#20294C] text-white text-[13px] font-semibold">
              {selectedIds.length} selected
            </div>
            <div className="font-num text-[17px] font-medium text-[#676B89]">
              {selectedSum >= 0 ? '+' : '−'}₹{formatINR(Math.abs(selectedSum))}
            </div>

            <div className="w-full rounded-[12px] border border-[#DDDFE9] bg-white overflow-visible relative">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setBulkTagOpen((o) => !o)}
                  className="w-full px-[16px] py-[13px] border-b border-[#DDDFE9] text-left text-[13px] font-semibold uppercase tracking-[0.5px] text-[#20294C] hover:bg-[#F0F1F5] flex items-center gap-[10px]"
                >
                  <Tag className="w-[15px] h-[15px]" />
                  <span>TAG ALL</span>
                </button>
                {bulkTagOpen && (
                  <TagPickerPopover
                    currentTag={null}
                    onSelect={(tag) => bulkUpdateTransactions(selectedIds, { tag })}
                    onClose={() => setBulkTagOpen(false)}
                  />
                )}
              </div>

              <button
                type="button"
                onClick={() => bulkUpdateTransactions(selectedIds, { tag: null })}
                className="w-full px-[16px] py-[13px] border-b border-[#DDDFE9] text-left text-[13px] font-semibold uppercase tracking-[0.5px] text-[#20294C] hover:bg-[#F0F1F5] flex items-center gap-[10px]"
              >
                <Tag className="w-[15px] h-[15px]" />
                <span>REMOVE TAG</span>
              </button>

              <button
                type="button"
                onClick={() => setBulkMerchantEditing((o) => !o)}
                className="w-full px-[16px] py-[13px] border-b border-[#DDDFE9] text-left text-[13px] font-semibold uppercase tracking-[0.5px] text-[#20294C] hover:bg-[#F0F1F5] flex items-center gap-[10px]"
              >
                <Store className="w-[15px] h-[15px]" />
                <span>EDIT MERCHANT</span>
              </button>

              {bulkMerchantEditing && (
                <div className="p-[12px] border-b border-[#DDDFE9] bg-[#F0F1F5] flex gap-[6px]">
                  <input
                    type="text"
                    value={bulkMerchantDraft}
                    onChange={(e) => setBulkMerchantDraft(e.target.value)}
                    placeholder="Merchant name"
                    className="flex-1 h-[32px] rounded-[6px] border border-[#C7CBDB] bg-white px-[8px] text-[13px]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (bulkMerchantDraft.trim()) {
                        bulkUpdateTransactions(selectedIds, {
                          merchant: bulkMerchantDraft.trim(),
                        });
                      }
                      setBulkMerchantEditing(false);
                      setBulkMerchantDraft('');
                    }}
                    className="px-[10px] rounded-[6px] bg-[#20294C] text-white text-[12px] font-semibold"
                  >
                    Save
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => bulkUpdateTransactions(selectedIds, { merchant: '' })}
                className="w-full px-[16px] py-[13px] border-b border-[#DDDFE9] text-left text-[13px] font-semibold uppercase tracking-[0.5px] text-[#20294C] hover:bg-[#F0F1F5] flex items-center gap-[10px]"
              >
                <Store className="w-[15px] h-[15px]" />
                <span>REMOVE MERCHANT</span>
              </button>

              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="w-full px-[16px] py-[13px] text-left text-[13px] font-semibold uppercase tracking-[0.5px] text-[#20294C] hover:bg-[#F0F1F5] flex items-center gap-[10px]"
              >
                <RotateCcw className="w-[15px] h-[15px]" />
                <span>DESELECT ALL</span>
              </button>
            </div>
          </aside>
        )}

        {/* Details Drawer (Compact or Expanded 3-pane) */}
        {activeTx && (
          <aside
            aria-label="Transaction Details"
            className="rounded-[16px] border border-[#C7CBDB] bg-[#E6E7EE]/55 p-[16px] sticky top-[24px]"
          >
            {/* Top Bar */}
            <div className="flex items-center justify-between gap-[8px] mb-[14px]">
              {expandedDetail ? (
                <div className="flex items-center gap-[6px]">
                  <button
                    type="button"
                    aria-label="Previous transaction"
                    disabled={activeIndex <= 0}
                    onClick={() => {
                      if (activeIndex > 0) setActiveTxId(filtered[activeIndex - 1].id);
                    }}
                    className="w-[38px] h-[34px] rounded-[8px] border border-[#C7CBDB] bg-white flex items-center justify-center text-[#20294C] disabled:opacity-40"
                  >
                    <ArrowLeft className="w-[15px] h-[15px]" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next transaction"
                    disabled={activeIndex < 0 || activeIndex >= filtered.length - 1}
                    onClick={() => {
                      if (activeIndex < filtered.length - 1) {
                        setActiveTxId(filtered[activeIndex + 1].id);
                      }
                    }}
                    className="w-[38px] h-[34px] rounded-[8px] border border-[#C7CBDB] bg-white flex items-center justify-center text-[#20294C] disabled:opacity-40"
                  >
                    <ArrowRight className="w-[15px] h-[15px]" />
                  </button>
                </div>
              ) : (
                <div />
              )}

              <div className="flex items-center gap-[8px]">
                <button
                  type="button"
                  onClick={() => setExpandedDetail((e) => !e)}
                  className="h-[34px] px-[12px] rounded-[8px] border border-[#C7CBDB] bg-white text-[13px] font-medium text-[#20294C] hover:border-[#375390] flex items-center gap-[6px]"
                >
                  {expandedDetail ? (
                    <>
                      <Minimize2 className="w-[14px] h-[14px]" />
                      <span>Minimize</span>
                    </>
                  ) : (
                    <>
                      <Maximize2 className="w-[14px] h-[14px]" />
                      <span>Expand</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExpandedDetail(false);
                    setActiveTxId(null);
                  }}
                  className="h-[34px] px-[12px] rounded-[8px] border border-[#C7CBDB] bg-white text-[13px] font-medium text-[#20294C] hover:border-[#375390] flex items-center gap-[6px]"
                >
                  <PanelRightClose className="w-[14px] h-[14px]" />
                  <span>Close</span>
                </button>
              </div>
            </div>

            <div
              className={`grid gap-0 rounded-[12px] border border-[#DDDFE9] bg-white overflow-hidden ${
                expandedDetail ? 'grid-cols-1 md:grid-cols-[1fr_280px]' : 'grid-cols-1'
              }`}
            >
              {/* Primary Detail Card */}
              <div className="p-[20px] flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-[16px]">
                    <span className="text-[14px] text-[#676B89]">
                      {expandedDetail ? activeTx.fullDateLabel : ''}
                    </span>
                    <button
                      type="button"
                      aria-label="Bookmark"
                      aria-pressed={activeTx.bookmarked}
                      onClick={() => toggleTransactionBookmark(activeTx.id)}
                      className="p-[6px] rounded-[6px] hover:bg-[#F0F1F5] text-[#20294C]"
                    >
                      <Bookmark
                        className={`w-[16px] h-[16px] ${
                          activeTx.bookmarked ? 'fill-[#20294C]' : 'text-[#979DB5]'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="text-center mb-[20px]">
                    <div className="font-num text-[32px] leading-[36px] font-semibold text-[#20294C] inline-flex items-baseline gap-[3px]">
                      <span className="text-[18px] font-normal text-[#979DB5]">
                        {activeTx.type === 'INCOMING' ? '+' : '−'}
                      </span>
                      <span className="text-[15px] text-[#979DB5] align-top">₹</span>
                      <span>
                        {formatINR(hideData ? activeTx.maskedAmount : activeTx.amount)}
                      </span>
                    </div>

                    <div className="mt-[12px] flex justify-center relative">
                      <button
                        type="button"
                        onClick={() =>
                          setOpenTagRowId(openTagRowId === `drawer-${activeTx.id}` ? null : `drawer-${activeTx.id}`)
                        }
                        className="h-[34px] px-[12px] rounded-[6px] bg-[#F0F1F5] hover:bg-[#DDDFE9] text-[12px] font-semibold uppercase tracking-[0.45px] text-[#20294C] inline-flex items-center gap-[6px]"
                      >
                        <TagCategoryIcon tag={activeTx.tag} />
                        <span>{activeTx.tag ?? 'ADD TAG'}</span>
                      </button>

                      {openTagRowId === `drawer-${activeTx.id}` && (
                        <TagPickerPopover
                          currentTag={activeTx.tag}
                          onSelect={(tag) => updateTransactionTag(activeTx.id, tag)}
                          onClose={() => setOpenTagRowId(null)}
                        />
                      )}
                    </div>
                  </div>

                  {!expandedDetail && (
                    <div className="space-y-[10px] pb-[16px] border-b border-[#DDDFE9] text-[14px] text-[#20294C]">
                      <div className="flex items-center gap-[10px]">
                        <Calendar className="w-[15px] h-[15px] text-[#676B89]" />
                        <span>{activeTx.fullDateLabel}</span>
                      </div>
                      <div className="flex items-center gap-[10px]">
                        <Store className="w-[15px] h-[15px] text-[#676B89]" />
                        <span>
                          {hideData ? activeTx.maskedMerchant : activeTx.merchant}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-[10px]">
                        <span className="flex items-center gap-[10px]">
                          <ArrowDownCircle className="w-[15px] h-[15px] text-[#676B89]" />
                          <span>
                            {activeTx.type === 'INCOMING' ? 'Received in' : 'Paid from'}{' '}
                            {activeTx.accountMask}
                          </span>
                        </span>
                        {bankById[activeTx.bankId] && (
                          <BankEmblem
                            glyph={bankById[activeTx.bankId].badgeGlyph}
                            bg={bankById[activeTx.bankId].badgeBg}
                            size={18}
                          />
                        )}
                      </div>
                    </div>
                  )}

                  {expandedDetail && (
                    <div className="rounded-[10px] border border-[#DDDFE9] overflow-hidden mb-[14px]">
                      <div className="p-[14px] border-b border-[#DDDFE9]">
                        <div className="text-[12px] text-[#676B89] flex items-center gap-[6px] mb-[6px]">
                          <Store className="w-[14px] h-[14px]" />
                          <span>
                            {activeTx.type === 'INCOMING' ? 'Received From' : 'Paid To'}
                          </span>
                        </div>
                        {editingMerchant ? (
                          <div className="flex gap-[8px]">
                            <input
                              type="text"
                              value={merchantDraft}
                              onChange={(e) => setMerchantDraft(e.target.value)}
                              className="flex-1 h-[32px] rounded-[6px] border border-[#C7CBDB] px-[8px] text-[14px]"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                updateTransactionMerchant(activeTx.id, merchantDraft.trim());
                                setEditingMerchant(false);
                              }}
                              className="px-[10px] rounded-[6px] bg-[#20294C] text-white text-[12px] font-semibold"
                            >
                              Save
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between text-[15px] text-[#20294C]">
                            <span>
                              {hideData ? activeTx.maskedMerchant : activeTx.merchant}
                            </span>
                            <button
                              type="button"
                              aria-label="Edit merchant"
                              onClick={() => {
                                setMerchantDraft(activeTx.merchant);
                                setEditingMerchant(true);
                              }}
                              className="p-[4px] text-[#676B89] hover:text-[#20294C]"
                            >
                              <Pencil className="w-[14px] h-[14px]" />
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="p-[14px] border-b border-[#DDDFE9]">
                        <div className="text-[13px] font-medium text-[#676B89] mb-[6px]">
                          Notes
                        </div>
                        <textarea
                          rows={2}
                          value={activeTx.notes}
                          onChange={(e) =>
                            updateTransactionNotes(activeTx.id, e.target.value)
                          }
                          placeholder="Something about this transaction you would like to recall later?"
                          className="w-full resize-none text-[14px] text-[#20294C] placeholder:text-[#979DB5] focus:outline-none"
                        />
                      </div>

                      <div className="px-[14px] py-[12px] flex items-center justify-between">
                        <span className="flex items-center gap-[8px] text-[14px] text-[#676B89]">
                          <EyeOff className="w-[15px] h-[15px]" />
                          <span>Exclude from Cash Flow</span>
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={activeTx.excludedFromCashFlow}
                          aria-label="Exclude from Cash Flow"
                          onClick={() => toggleTransactionExcluded(activeTx.id)}
                          className={`w-[34px] h-[20px] rounded-full p-[2px] flex items-center transition ${
                            activeTx.excludedFromCashFlow
                              ? 'bg-[#20294C] justify-end'
                              : 'bg-[#C7CBDB] justify-start'
                          }`}
                        >
                          <span className="w-[16px] h-[16px] rounded-full bg-white" />
                        </button>
                      </div>
                    </div>
                  )}

                  {!expandedDetail && (
                    <>
                      <div className="py-[14px] border-b border-[#DDDFE9] flex items-center justify-between">
                        <span className="flex items-center gap-[8px] text-[14px] text-[#676B89]">
                          <EyeOff className="w-[15px] h-[15px]" />
                          <span>Exclude from Cash Flow</span>
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={activeTx.excludedFromCashFlow}
                          aria-label="Exclude from Cash Flow"
                          onClick={() => toggleTransactionExcluded(activeTx.id)}
                          className={`w-[34px] h-[20px] rounded-full p-[2px] flex items-center transition ${
                            activeTx.excludedFromCashFlow
                              ? 'bg-[#20294C] justify-end'
                              : 'bg-[#C7CBDB] justify-start'
                          }`}
                        >
                          <span className="w-[16px] h-[16px] rounded-full bg-white" />
                        </button>
                      </div>

                      <div className="py-[14px] border-b border-[#DDDFE9]">
                        <div className="flex items-center gap-[8px] text-[14px] text-[#676B89] mb-[6px]">
                          <Calendar className="w-[15px] h-[15px]" />
                          <span>Notes</span>
                        </div>
                        <textarea
                          rows={2}
                          value={activeTx.notes}
                          onChange={(e) =>
                            updateTransactionNotes(activeTx.id, e.target.value)
                          }
                          placeholder="Something about this transaction you would like to recall later?"
                          className="w-full resize-none text-[14px] text-[#20294C] placeholder:text-[#979DB5] focus:outline-none"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={() => setExpandedDetail(true)}
                        className="w-full pt-[14px] flex items-center justify-between text-[14px] font-semibold text-[#20294C] hover:text-[#0A2D67]"
                      >
                        <span>More Details</span>
                        <Maximize2 className="w-[14px] h-[14px]" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Expanded Properties Column */}
              {expandedDetail && (
                <div className="border-t md:border-t-0 md:border-l border-[#DDDFE9] divide-y divide-[#DDDFE9]">
                  <div className="p-[12px]">
                    <div className="relative">
                      <Search className="w-[14px] h-[14px] text-[#979DB5] absolute left-[10px] top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={propQuery}
                        onChange={(e) => setPropQuery(e.target.value)}
                        placeholder="Filter properties"
                        className="w-full h-[34px] rounded-[8px] border border-[#C7CBDB] bg-[#F0F1F5]/60 pl-[30px] pr-[10px] text-[13px]"
                      />
                    </div>
                  </div>

                  {[
                    {
                      label: 'Transaction Type',
                      value: activeTx.type === 'INCOMING' ? 'Incoming' : 'Outgoing',
                    },
                    { label: 'Reference/UTR', value: activeTx.referenceId },
                    {
                      label: 'Amount',
                      value: String(hideData ? activeTx.maskedAmount : activeTx.amount),
                    },
                    {
                      label: 'Credited To',
                      value: activeTx.accountMask,
                    },
                    {
                      label: 'Received From',
                      value: hideData ? activeTx.maskedMerchant : activeTx.merchant,
                    },
                    {
                      label: 'Narration',
                      value: activeTx.narration,
                      copyable: true,
                    },
                    {
                      label: 'Transaction Timestamp',
                      value: activeTx.fullDateLabel,
                    },
                  ]
                    .filter(
                      (p) =>
                        !propQuery.trim() ||
                        p.label.toLowerCase().includes(propQuery.toLowerCase()) ||
                        p.value.toLowerCase().includes(propQuery.toLowerCase())
                    )
                    .map((prop) => (
                      <div key={prop.label} className="p-[14px]">
                        <div className="text-[12px] text-[#676B89] mb-[2px]">
                          {prop.label}
                        </div>
                        <div className="flex items-start justify-between gap-[8px] text-[14px] font-medium text-[#20294C] break-all">
                          <span>{prop.value}</span>
                          {prop.copyable && (
                            <button
                              type="button"
                              aria-label="Copy narration"
                              onClick={() => {
                                navigator.clipboard?.writeText(prop.value);
                                setCopiedNarration(true);
                                setTimeout(() => setCopiedNarration(false), 1200);
                              }}
                              className="p-[4px] rounded-[6px] bg-[#F0F1F5] text-[#676B89] hover:text-[#20294C] shrink-0"
                            >
                              {copiedNarration ? (
                                <CheckCircle2 className="w-[14px] h-[14px] text-[#42C251]" />
                              ) : (
                                <Copy className="w-[14px] h-[14px]" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
