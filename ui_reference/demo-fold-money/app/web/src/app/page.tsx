'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpDown,
  Check,
  Landmark,
  Pencil,
  PieChart,
  ReceiptText,
} from 'lucide-react';
import { AreaCashChart } from '@/components/AreaCashChart';
import {
  BankEmblem,
  SubCategoryGlyph,
  TagCategoryIcon,
} from '@/components/Icons';
import { SimpleDropdown } from '@/components/SimpleDropdown';
import { TagPickerPopover } from '@/components/TagPickerPopover';
import {
  formatINR,
  HOME_RECENT_DISPLAY_OVERRIDES,
} from '@/lib/api/mockData';
import { useAppStore } from '@/lib/api/store';
import type { BankId, BalanceSeriesPoint } from '@/lib/api/types';

function SpendingArcRing({
  percentage,
  icon,
}: {
  percentage: number;
  icon: string;
}) {
  const size = 68;
  const r = 26;
  const cx = size / 2;
  const cy = size / 2;
  const startDeg = 135;
  const totalSweep = 270;
  const activeSweep = (Math.max(8, Math.min(100, percentage)) / 100) * totalSweep;

  const polar = (deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  };

  const arcPath = (fromDeg: number, sweep: number) => {
    const p1 = polar(fromDeg);
    const p2 = polar(fromDeg + sweep);
    const largeArc = sweep > 180 ? 1 : 0;
    return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${p2.x.toFixed(
      2
    )} ${p2.y.toFixed(2)}`;
  };

  return (
    <div className="relative w-[68px] h-[58px] mx-auto flex items-center justify-center">
      <svg viewBox={`0 0 ${size} ${size}`} className="w-[68px] h-[68px]" aria-hidden="true">
        <path
          d={arcPath(startDeg, totalSweep)}
          fill="none"
          stroke="#F0F1F5"
          strokeWidth={9.5}
          strokeLinecap="round"
        />
        <path
          d={arcPath(startDeg, activeSweep)}
          fill="none"
          stroke="#979DB5"
          strokeWidth={9.5}
          strokeLinecap="round"
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center pt-[2px]">
        <SubCategoryGlyph icon={icon} />
      </div>
    </div>
  );
}

export default function HomePage() {
  const {
    hideData,
    banks,
    selectedBankIds,
    toggleBankSelection,
    cashFlowMonths,
    spendingMonths,
    transactions,
    updateTransactionTag,
  } = useAppStore();

  const [cashFlowKey, setCashFlowKey] = useState(cashFlowMonths[0].key);
  const [spendingKey, setSpendingKey] = useState(spendingMonths[0].key);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(
    spendingMonths[0].categories[0].id
  );
  const [recentType, setRecentType] = useState<'all' | 'incoming' | 'outgoing'>('all');
  const [recentBank, setRecentBank] = useState<'all' | BankId>('all');
  const [openTagTxId, setOpenTagTxId] = useState<string | null>(null);

  const selectedBanks = useMemo(
    () => banks.filter((b) => selectedBankIds.includes(b.id)),
    [banks, selectedBankIds]
  );

  const cumulativeBalance = useMemo(() => {
    if (hideData) return 345;
    return selectedBanks.reduce((acc, b) => acc + b.balance, 0);
  }, [selectedBanks, hideData]);

  const cumulativeSeries = useMemo<BalanceSeriesPoint[]>(() => {
    if (selectedBanks.length === 0) return [];
    const base = selectedBanks[0].series;
    return base.map((pt, idx) => ({
      ...pt,
      balance: selectedBanks.reduce(
        (sum, b) => sum + (b.series[idx]?.balance ?? 0),
        0
      ),
    }));
  }, [selectedBanks]);

  const activeCashFlow = useMemo(
    () => cashFlowMonths.find((m) => m.key === cashFlowKey) ?? cashFlowMonths[0],
    [cashFlowMonths, cashFlowKey]
  );

  const activeSpendingMonth = useMemo(
    () => spendingMonths.find((m) => m.key === spendingKey) ?? spendingMonths[0],
    [spendingMonths, spendingKey]
  );

  const activeCategory = useMemo(
    () =>
      activeSpendingMonth.categories.find((c) => c.id === selectedCategoryId) ??
      activeSpendingMonth.categories[0],
    [activeSpendingMonth, selectedCategoryId]
  );

  const recentList = useMemo(() => {
    return transactions
      .filter((t) => {
        if (recentType === 'incoming' && t.type !== 'INCOMING') return false;
        if (recentType === 'outgoing' && t.type !== 'OUTGOING') return false;
        if (recentBank !== 'all' && t.bankId !== recentBank) return false;
        return true;
      })
      .slice(0, 10);
  }, [transactions, recentType, recentBank]);

  const displayAmount = (val: number, maskedVal: number) =>
    formatINR(hideData ? maskedVal : val);

  return (
    <div className="grid grid-cols-1 min-[1024px]:grid-cols-[minmax(0,1fr)_320px] gap-[20px] items-start pt-[44px] md:pt-[76px]">
      {/* Left 2-row Dashboard Canvas */}
      <div className="flex flex-col gap-[24px] min-w-0">
        {/* Greeting Header */}
        <section className="px-[4px] md:pl-[32px] pt-[12px] min-h-[60px]" aria-label="Daily greeting">
          <p className="text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] text-[#676B89] m-0">
            GOOD MORNING, ALEX
          </p>
          <h1 className="text-[17px] leading-[24px] font-semibold uppercase tracking-[0.4px] text-[#20294C] mt-[4px] mb-0">
            IT’S 30TH OF NOVEMBER, A MONDAY
          </h1>
        </section>

        {/* Row 1: Banks + Cumulative Cash & Cash Flow */}
        <div className="grid grid-cols-1 min-[1336px]:grid-cols-[656px_320px] gap-[20px]">
          {/* Card 1: Banks + Cumulative Cash */}
          <section
            aria-label="Banks and Cumulative Cash"
            className="bg-white rounded-[16px] shadow-card pl-[24px] py-[24px] pr-[24px] sm:pr-0 min-h-[434px] flex flex-col sm:flex-row gap-[24px] overflow-x-auto"
          >
            {/* Banks Checkbox List */}
            <div className="w-full sm:w-[172px] shrink-0 flex flex-col">
              <div className="flex items-center gap-[8px] text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] text-[#676B89] mb-[18px]">
                <Landmark className="w-[16px] h-[16px]" strokeWidth={1.7} />
                <span>BANKS</span>
              </div>

              <div className="flex flex-col gap-[10px]">
                {banks.map((bank) => {
                  const checked = selectedBankIds.includes(bank.id);
                  return (
                    <label
                      key={bank.id}
                      className={`h-[44px] rounded-[8px] px-[10px] flex items-center justify-between cursor-pointer transition select-none ${
                        checked
                          ? 'bg-[#F0F1F5] text-[#20294C]'
                          : 'bg-[#F0F1F5] opacity-60 text-[#979DB5]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleBankSelection(bank.id)}
                        className="sr-only"
                        aria-label={`Include ${bank.shortName}`}
                      />
                      <span className="flex items-center gap-[10px]">
                        <span
                          className={`w-[16px] h-[16px] rounded-[9999px] flex items-center justify-center transition ${
                            checked ? 'bg-[#979DB5] text-white' : 'bg-[#DDDFE9] text-transparent'
                          }`}
                        >
                          <Check className="w-[10px] h-[10px]" strokeWidth={3} />
                        </span>
                        <BankEmblem glyph={bank.badgeGlyph} bg={bank.badgeBg} size={20} />
                      </span>
                      <span className="font-num text-[14px] leading-[20px] font-medium tabular-nums">
                        ₹{displayAmount(bank.balance, bank.maskedBalance)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Cumulative Cash Total + Area Chart */}
            <div className="flex-1 min-w-[260px] flex flex-col justify-between">
              <div className="sm:pr-[24px]">
                <div className="flex items-center gap-[8px] text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] text-[#676B89] mb-[24px]">
                  <span className="w-[18px] h-[18px] rounded-[9999px] bg-[#676B89] text-white text-[10px] font-bold inline-flex items-center justify-center">
                    ₹
                  </span>
                  <span>CUMULATIVE CASH</span>
                </div>

                <div className="flex items-start text-[#20294C] mt-[30px]">
                  <span className="font-num text-[24px] leading-[24px] font-medium text-[#676B89] mr-[3px] mt-[4px]">
                    ₹
                  </span>
                  <p className="font-num text-[56px] leading-[56px] font-medium tracking-[-0.035em] m-0">
                    {formatINR(cumulativeBalance)}
                  </p>
                </div>
              </div>

              <div className="mt-[22px]">
                <AreaCashChart points={cumulativeSeries} height={174} />
              </div>
            </div>
          </section>

          {/* Card 2: Cash Flow */}
          <section
            aria-label="Cash Flow"
            className="bg-white rounded-[16px] border border-[#DDDFE9] min-h-[434px] flex flex-col justify-between overflow-hidden"
          >
            <div className="p-[24px]">
              <div className="flex items-center justify-between gap-[8px] mb-[26px]">
                <div className="flex items-center gap-[8px] text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] text-[#676B89]">
                  <ArrowUpDown className="w-[16px] h-[16px]" strokeWidth={1.7} />
                  <span>CASH FLOW</span>
                </div>

                <SimpleDropdown
                  ariaLabel="Select cash flow month"
                  value={cashFlowKey}
                  onChange={setCashFlowKey}
                  menuWidthClass="w-[146px]"
                  options={cashFlowMonths.map((m) => ({
                    value: m.key,
                    label: m.label,
                  }))}
                />
              </div>

              <div className="space-y-[22px]">
                <div className="flex items-baseline justify-between gap-[8px]">
                  <div className="flex items-baseline gap-[4px]">
                    <span className="text-[17px] text-[#979DB5] font-medium">+</span>
                    <span className="text-[14px] text-[#979DB5] align-top">₹</span>
                    <p className="font-num text-[32px] leading-[32px] font-medium text-[#20294C] m-0">
                      {displayAmount(activeCashFlow.incoming, 233456)}
                    </p>
                  </div>
                  <span className="text-[14px] font-semibold uppercase tracking-[0.56px] text-[#676B89]">
                    INCOMING
                  </span>
                </div>

                <div className="flex items-baseline justify-between gap-[8px]">
                  <div className="flex items-baseline gap-[4px]">
                    <span className="text-[17px] text-[#979DB5] font-medium">−</span>
                    <span className="text-[14px] text-[#979DB5] align-top">₹</span>
                    <p className="font-num text-[32px] leading-[32px] font-medium text-[#676B89] m-0">
                      {displayAmount(activeCashFlow.outgoing, 7343)}
                    </p>
                  </div>
                  <span className="text-[14px] font-semibold uppercase tracking-[0.56px] text-[#676B89]">
                    OUTGOING
                  </span>
                </div>

                <div className="flex items-baseline justify-between gap-[8px]">
                  <div className="flex items-baseline gap-[4px]">
                    <span className="text-[17px] text-[#979DB5] font-medium">−</span>
                    <span className="text-[14px] text-[#979DB5] align-top">₹</span>
                    <p className="font-num text-[32px] leading-[32px] font-medium text-[#676B89] m-0">
                      {displayAmount(activeCashFlow.invested, 34336)}
                    </p>
                  </div>
                  <span className="text-[14px] font-semibold uppercase tracking-[0.56px] text-[#676B89]">
                    INVESTED
                  </span>
                </div>

                <div className="border-t border-[#DDDFE9] pt-[18px] flex items-baseline justify-between gap-[8px]">
                  <div className="flex items-baseline gap-[4px] pl-[12px]">
                    <span className="text-[14px] text-[#979DB5] align-top">₹</span>
                    <p className="font-num text-[32px] leading-[32px] font-medium text-[#20294C] m-0">
                      {displayAmount(activeCashFlow.left, 1242487)}
                    </p>
                  </div>
                  <span className="text-[14px] font-semibold uppercase tracking-[0.56px] text-[#676B89]">
                    LEFT
                  </span>
                </div>
              </div>
            </div>

            <div className="border-t border-[#DDDFE9] px-[24px] py-[16px] text-[14px] leading-[20px] text-[#676B89]">
              Monthly avg. +₹{displayAmount(activeCashFlow.avgIncoming, 1488)}, -₹
              {displayAmount(activeCashFlow.avgOutgoing, 233)}, calculated over last six months.
            </div>
          </section>
        </div>

        {/* Row 2: Spending Summary */}
        <section
          aria-label="Spending Summary"
          className="bg-white rounded-[16px] border border-[#DDDFE9] min-h-[470px] grid grid-cols-1 md:grid-cols-[348px_1fr] overflow-hidden"
        >
          {/* Left Category Selector */}
          <div className="p-[24px] border-b md:border-b-0 md:border-r border-[#DDDFE9] flex flex-col justify-between gap-[20px]">
            <div>
              <div className="flex items-center justify-between gap-[8px] mb-[24px]">
                <div className="flex items-center gap-[8px] text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] text-[#676B89]">
                  <PieChart className="w-[16px] h-[16px]" strokeWidth={1.7} />
                  <span>SPENDING SUMMARY</span>
                </div>

                <SimpleDropdown
                  ariaLabel="Select spending summary month"
                  value={spendingKey}
                  onChange={(val) => {
                    setSpendingKey(val);
                    const nextM = spendingMonths.find((m) => m.key === val);
                    if (nextM && nextM.categories[0]) {
                      setSelectedCategoryId(nextM.categories[0].id);
                    }
                  }}
                  menuWidthClass="w-[140px]"
                  options={spendingMonths.map((m) => ({
                    value: m.key,
                    label: m.label,
                  }))}
                />
              </div>

              <div className="space-y-[8px]">
                {activeSpendingMonth.categories.map((cat) => {
                  const active = cat.id === activeCategory.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedCategoryId(cat.id)}
                      className={`w-full h-[40px] rounded-[8px] px-[8px] flex items-center justify-between transition ${
                        active
                          ? 'border border-[#375390] bg-white shadow-subtle'
                          : 'border border-transparent hover:bg-[#F0F1F5]/60'
                      }`}
                    >
                      <span className="flex items-center gap-[10px] min-w-0">
                        <span className="w-[32px] h-[32px] rounded-[8px] bg-[#F0F1F5] shrink-0" />
                        <span className="text-[14px] font-semibold uppercase tracking-[0.56px] text-[#20294C] truncate">
                          {cat.label}
                        </span>
                      </span>

                      {active ? (
                        <span className="text-[#20294C] text-[14px] pr-[4px]">▶</span>
                      ) : (
                        <span className="font-num text-[14px] text-[#676B89] pr-[4px]">
                          -₹{displayAmount(cat.total, Math.round(cat.total * 0.4))}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <Link
              href="/transactions?untagged=true"
              className="h-[40px] rounded-[8px] border border-[#C7CBDB] bg-white px-[14px] flex items-center justify-center text-[14px] font-semibold text-[#20294C] hover:border-[#375390] transition"
            >
              {activeSpendingMonth.untaggedCount} untagged transactions in{' '}
              {activeSpendingMonth.label.split(' ')[0]}
            </Link>
          </div>

          {/* Right Sub-category Rings */}
          <div className="p-[28px] flex flex-col">
            <div>
              <h2 className="font-num text-[24px] leading-[34px] font-medium text-[#20294C] m-0">
                {activeCategory.name}
              </h2>
              <p className="font-num text-[24px] leading-[32px] font-medium text-[#676B89] mt-[4px]">
                − <span className="text-[16px] align-top">₹</span>
                {displayAmount(activeCategory.total, 319)}
              </p>
            </div>

            <div className="flex-1 flex items-center justify-center py-[32px]">
              <div className="flex flex-wrap items-center justify-center gap-[40px]">
                {activeCategory.subCategories.map((sub) => (
                  <div key={sub.name} className="text-center min-w-[84px]">
                    <SpendingArcRing percentage={sub.percentage} icon={sub.icon} />
                    <div className="text-[14px] leading-[20px] text-[#676B89] mt-[6px]">
                      {sub.name}
                    </div>
                    <div className="font-num text-[15px] leading-[20px] font-semibold text-[#20294C]">
                      ₹{displayAmount(sub.amount, Math.round(sub.amount * 0.45))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Right Sidebar: Recent Transactions */}
      <aside aria-label="Recent Transactions" className="w-full min-[1024px]:w-[320px] shrink-0 pt-[18px]">
        <div className="flex items-center justify-between mb-[12px]">
          <h2 className="text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] text-[#676B89] m-0">
            RECENT TRANSACTIONS
          </h2>
          <Link
            href="/transactions"
            className="text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] text-[#20294C] hover:text-[#0A2D67]"
          >
            SEE ALL
          </Link>
        </div>

        <div className="grid grid-cols-2 gap-[8px] mb-[14px]">
          <SimpleDropdown
            ariaLabel="Filter recent transactions type"
            value={recentType}
            onChange={(v) => setRecentType(v as 'all' | 'incoming' | 'outgoing')}
            buttonClassName="w-full"
            menuWidthClass="w-[170px]"
            align="left"
            options={[
              { value: 'all', label: 'All transactions' },
              { value: 'incoming', label: 'Incoming' },
              { value: 'outgoing', label: 'Outgoing' },
            ]}
          />
          <SimpleDropdown
            ariaLabel="Filter recent transactions bank"
            value={recentBank}
            onChange={(v) => setRecentBank(v as 'all' | BankId)}
            buttonClassName="w-full"
            menuWidthClass="w-[210px]"
            align="right"
            options={[
              { value: 'all', label: 'All banks' },
              ...banks.map((b) => ({
                value: b.id,
                label: b.shortName,
                subLabel: b.accountNumber,
              })),
            ]}
          />
        </div>

        <div className="space-y-[12px]">
          {recentList.map((tx) => {
            const isIncoming = tx.type === 'INCOMING';
            const merchantLabel = hideData ? tx.maskedMerchant : tx.merchant;
            const dateLabel = HOME_RECENT_DISPLAY_OVERRIDES[tx.id] ?? tx.displayDate;
            const popoverOpen = openTagTxId === tx.id;

            return (
              <div
                key={tx.id}
                className="group relative rounded-[12px] border border-[#DDDFE9] bg-white p-[14px] shadow-subtle hover:border-[#C7CBDB] transition"
              >
                <div className="flex items-center justify-between gap-[8px] mb-[14px]">
                  <Link
                    href={`/transactions?tx=${tx.id}`}
                    className="flex items-center gap-[6px] min-w-0 text-[16px] leading-[20px] text-[#676B89] hover:text-[#20294C] truncate"
                  >
                    <Pencil className="w-[14px] h-[14px] opacity-0 group-hover:opacity-100 text-[#979DB5] shrink-0 transition" />
                    <span className="truncate">{merchantLabel}</span>
                  </Link>
                  <span className="text-[14px] leading-[20px] text-[#676B89] whitespace-nowrap shrink-0">
                    {dateLabel}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-[8px]">
                  <Link
                    href={`/transactions?tx=${tx.id}`}
                    className="font-num text-[20px] leading-[24px] font-medium flex items-baseline gap-[2px]"
                  >
                    <span className="text-[14px] text-[#979DB5] font-normal mr-[2px]">
                      {isIncoming ? '+' : '−'}
                    </span>
                    <span className="text-[14px] text-[#979DB5] align-top">₹</span>
                    <span className="text-[#20294C]">
                      {displayAmount(tx.amount, tx.maskedAmount)}
                    </span>
                  </Link>

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setOpenTagTxId(popoverOpen ? null : tx.id)}
                      className={`h-[34px] px-[10px] rounded-[4px] text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] flex items-center gap-[6px] transition ${
                        popoverOpen
                          ? 'bg-[#20294C] text-white'
                          : 'bg-[#F0F1F5] text-[#20294C] hover:bg-[#DDDFE9]'
                      }`}
                    >
                      <TagCategoryIcon tag={tx.tag} />
                      <span>{tx.tag ?? 'ADD TAG'}</span>
                    </button>

                    {popoverOpen && (
                      <TagPickerPopover
                        currentTag={tx.tag}
                        onSelect={(tag) => updateTransactionTag(tx.id, tag)}
                        onClose={() => setOpenTagTxId(null)}
                      />
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <Link
          href="/transactions"
          className="mt-[18px] mb-[12px] flex items-center justify-center gap-[8px] text-[16px] font-semibold text-[#20294C] hover:text-[#0A2D67] py-[8px]"
        >
          <ReceiptText className="w-[16px] h-[16px]" />
          <span>See All Transactions</span>
        </Link>
      </aside>
    </div>
  );
}
