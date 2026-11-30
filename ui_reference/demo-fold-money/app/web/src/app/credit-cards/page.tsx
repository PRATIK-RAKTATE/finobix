'use client';

import React, { useMemo, useState } from 'react';
import { Calendar, CheckCircle2, Clock } from 'lucide-react';
import { BankEmblem } from '@/components/Icons';
import { TransactionLedger } from '@/components/TransactionLedger';
import { formatINR } from '@/lib/api/mockData';
import { useAppStore } from '@/lib/api/store';

type KpiMetric = 'limit' | 'unbilled' | 'billed' | 'outstanding' | 'left';

export default function CreditCardsPage() {
  const { hideData, creditCards, cardTransactions } = useAppStore();
  const [selectedCardId, setSelectedCardId] = useState(creditCards[0].id);
  const [selectedKpi, setSelectedKpi] = useState<KpiMetric>('billed');

  const activeCard = useMemo(
    () => creditCards.find((c) => c.id === selectedCardId) ?? creditCards[0],
    [creditCards, selectedCardId]
  );

  const scopedTransactions = useMemo(
    () => cardTransactions.filter((t) => t.creditCardId === activeCard.id),
    [cardTransactions, activeCard.id]
  );

  const maskScale = hideData ? 0.65 : 1;

  const kpis: Array<{
    key: KpiMetric;
    label: string;
    value: number;
    sub: string;
    highlightValue?: boolean;
  }> = [
    {
      key: 'limit',
      label: 'Limit',
      value: Math.round(activeCard.limit * maskScale),
      sub: 'Available to spend',
    },
    {
      key: 'unbilled',
      label: 'Unbilled',
      value: activeCard.unbilled === 0 ? 0 : Math.round(activeCard.unbilled * maskScale * 100) / 100,
      sub: activeCard.unbilledSince,
    },
    {
      key: 'billed',
      label: 'Billed',
      value: Math.round(activeCard.billed * maskScale * 100) / 100,
      sub: 'Unpaid dues',
      highlightValue: true,
    },
    {
      key: 'outstanding',
      label: 'Outstanding',
      value: Math.round(activeCard.outstanding * maskScale * 100) / 100,
      sub: 'Bill + Unpaid',
    },
    {
      key: 'left',
      label: 'Left',
      value: Math.round(activeCard.left * maskScale * 100) / 100,
      sub: 'Balance',
    },
  ];

  return (
    <div className="space-y-[24px] pt-[46px]">
      {/* Card Selector Strip */}
      <section
        aria-label="Credit cards list"
        className="rounded-[12px] border border-[#C7CBDB] bg-[rgba(230,231,238,0.5)] px-[10px] py-[8px] overflow-visible"
      >
        <div className="flex items-end gap-[8px] min-w-max overflow-x-auto sm:overflow-visible">
          {creditCards.map((card) => {
            const active = card.id === activeCard.id;
            return (
              <div key={card.id} className="relative flex flex-col items-center">
                {card.dueBadge && (
                  <span
                    className={`absolute -top-[42px] px-[12px] py-[4px] rounded-[8px] text-[14px] font-semibold whitespace-nowrap shadow-subtle ${
                      active
                        ? 'bg-[#20294C] text-white'
                        : 'bg-[#C7CBDB] text-[#20294C]'
                    }`}
                  >
                    {card.dueBadge}
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => setSelectedCardId(card.id)}
                  aria-pressed={active}
                  style={{
                    backgroundColor: active ? card.activeBg : '#FFFFFF',
                    borderColor: active ? card.activeBorder : '#DDDFE9',
                  }}
                  className={`relative w-[143px] h-[86px] rounded-[8px] border p-[10px] flex flex-col justify-between text-left overflow-hidden transition ${
                    active
                      ? 'text-white shadow-control'
                      : 'text-[#979DB5] hover:border-[#C7CBDB] hover:text-[#676B89]'
                  }`}
                >
                  {active && (
                    <svg
                      viewBox="0 0 143 86"
                      className="absolute inset-0 w-full h-full pointer-events-none opacity-20"
                      fill="none"
                      aria-hidden="true"
                    >
                      <circle cx="110" cy="18" r="46" stroke="#FFFFFF" strokeWidth="1.5" />
                      <circle cx="110" cy="18" r="62" stroke="#FFFFFF" strokeWidth="1.5" />
                      <circle cx="110" cy="18" r="78" stroke="#FFFFFF" strokeWidth="1.5" />
                    </svg>
                  )}

                  <div className="relative z-10 flex items-center justify-between w-full">
                    <BankEmblem
                      glyph={card.badgeGlyph}
                      bg={active ? 'rgba(255,255,255,0.22)' : card.badgeColor}
                      size={20}
                    />
                    <span className="font-num text-[14px] tracking-[0.5px]">
                      **{card.last4}
                    </span>
                  </div>

                  <div className="relative z-10 text-[14px] leading-[16px] font-medium truncate w-full">
                    {card.name}
                  </div>
                </button>

                <span
                  className={`mt-[5px] h-[3px] w-[124px] rounded-[9999px] transition ${
                    active ? 'bg-[#676B89]' : 'bg-transparent'
                  }`}
                />
              </div>
            );
          })}
        </div>
      </section>

      {/* 5-Column KPI Summary Strip (intrinsic compact widths + trailing flex-1 fill matching reference) */}
      <section
        aria-label="Card balance breakdown"
        className="rounded-[12px] border border-[#C7CBDB] bg-[rgba(230,231,238,0.5)] overflow-x-auto"
      >
        <div className="flex items-stretch min-w-[780px] divide-x divide-[#DDDFE9]">
          {kpis.map((item) => {
            const isSelected = selectedKpi === item.key;
            const isNeg = item.value < 0;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setSelectedKpi(item.key)}
                className={`px-[26px] py-[24px] shrink-0 text-left transition ${
                  isSelected ? 'bg-white' : 'bg-transparent hover:bg-white/60'
                }`}
              >
                <div className="text-[14px] leading-[20px] text-[#676B89] mb-[8px]">{item.label}</div>
                <div
                  className={`font-num text-[32px] leading-[32px] tracking-[-0.025em] font-medium flex items-baseline gap-[2px] ${
                    isSelected || item.key === 'outstanding' || item.key === 'left'
                      ? 'text-[#20294C]'
                      : 'text-[#676B89]'
                  }`}
                >
                  {isNeg && <span className="text-[17px] mr-[2px]">−</span>}
                  <span className="text-[14px] text-[#979DB5] align-top">₹</span>
                  <span>{formatINR(item.value)}</span>
                </div>
                <div className="text-[14px] leading-[20px] text-[#676B89] mt-[12px]">{item.sub}</div>
              </button>
            );
          })}
          <div className="flex-1 bg-transparent" aria-hidden="true" />
        </div>
      </section>

      {/* Statement Progress Bar */}
      <section
        aria-label="Statement cycle status"
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-[16px]"
      >
        <div
          className={`inline-flex items-center gap-[8px] px-[14px] py-[7px] rounded-[9999px] text-[14px] font-medium w-fit ${
            activeCard.statementStatusTone === 'arrived'
              ? 'bg-[#20294C] text-white'
              : 'bg-white border border-[#C7CBDB] text-[#20294C]'
          }`}
        >
          {activeCard.statementStatusTone === 'arrived' ? (
            <CheckCircle2 className="w-[16px] h-[16px]" />
          ) : (
            <Clock className="w-[16px] h-[16px] text-[#676B89]" />
          )}
          <span>{activeCard.statementStatus}</span>
        </div>

        <div className="hidden md:block flex-1 h-px border-t border-dashed border-[#C7CBDB] mx-[8px]" />

        <div className="text-left sm:text-right shrink-0">
          <div className="text-[14px] text-[#676B89] flex items-center sm:justify-end gap-[6px]">
            <Calendar className="w-[14px] h-[14px] text-[#979DB5]" />
            <span>Next statement on</span>
          </div>
          <div className="font-num text-[17px] font-semibold text-[#20294C]">
            {activeCard.nextStatementDate}
          </div>
        </div>
      </section>

      {/* Card Transactions Ledger */}
      <TransactionLedger mode="credit-card" sourceTransactions={scopedTransactions} />
    </div>
  );
}
