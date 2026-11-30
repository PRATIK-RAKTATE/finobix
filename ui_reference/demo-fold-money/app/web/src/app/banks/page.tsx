'use client';

import React, { useState } from 'react';
import { Check, Copy, ReceiptText } from 'lucide-react';
import { AreaCashChart } from '@/components/AreaCashChart';
import { BankEmblem } from '@/components/Icons';
import { formatINR } from '@/lib/api/mockData';
import { useAppStore } from '@/lib/api/store';
import type { BankAccount } from '@/lib/api/types';

export default function BanksPage() {
  const { hideData, banks } = useAppStore();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [preparingBankId, setPreparingBankId] = useState<string | null>(null);

  const copyValue = (key: string, value: string) => {
    navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1400);
  };

  const copyAllDetails = (bank: BankAccount) => {
    const text = [
      `Bank: ${bank.name}`,
      `Account Number: ${bank.accountNumber}`,
      `IFSC Code: ${bank.ifscCode}`,
      `SWIFT BIC: ${bank.swiftBic}`,
      `Holder's Name: ${bank.holderName}`,
    ].join('\n');
    copyValue(`all-${bank.id}`, text);
  };

  const downloadStatement = (bank: BankAccount) => {
    setPreparingBankId(bank.id);
    setTimeout(() => {
      const csv = [
        'Date,Total Balance',
        ...bank.series.map((p) => `${p.date},${p.balance}`),
      ].join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${bank.id}-statement.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setPreparingBankId(null);
    }, 450);
  };

  return (
    <div className="pt-[42px] pb-[24px]">
      <ul className="grid grid-cols-1 md:grid-cols-2 gap-[24px] list-none p-0 m-0">
        {banks.map((bank) => {
          const allCopied = copiedKey === `all-${bank.id}`;
          const isPreparing = preparingBankId === bank.id;
          const balance = hideData ? bank.maskedBalance : bank.balance;

          const detailRows = [
            { key: 'acc', label: 'ACCOUNT NUMBER', value: bank.accountNumber },
            { key: 'ifsc', label: 'IFSC CODE', value: bank.ifscCode },
            { key: 'swift', label: 'SWIFT BIC', value: bank.swiftBic },
            { key: 'holder', label: "HOLDER'S NAME", value: bank.holderName },
          ];

          return (
            <li key={bank.id}>
              <div className="rounded-[16px] border border-[#DDDFE9] bg-white min-h-[322px] grid grid-cols-1 sm:grid-cols-[1fr_328px] overflow-hidden">
                {/* Left Column: Bank Name, Balance & Area Chart */}
                <div className="flex flex-col justify-between border-b sm:border-b-0 sm:border-r border-[#DDDFE9] min-w-0">
                  <div>
                    <div className="px-[24px] py-[18px] border-b border-[#DDDFE9] flex items-center gap-[10px]">
                      <BankEmblem glyph={bank.badgeGlyph} bg={bank.badgeBg} size={20} />
                      <h2 className="text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] text-[#676B89] truncate m-0">
                        {bank.name}
                      </h2>
                    </div>

                    <div className="px-[24px] pt-[24px] flex items-start text-[#20294C]">
                      <span className="font-num text-[16px] text-[#676B89] mr-[3px] mt-[3px]">
                        ₹
                      </span>
                      <p className="font-num text-[32px] leading-[32px] font-medium m-0">
                        {formatINR(balance)}
                      </p>
                    </div>
                  </div>

                  <div className="pt-[16px]">
                    <AreaCashChart
                      points={bank.series}
                      height={152}
                      showXAxis={false}
                    />
                  </div>
                </div>

                {/* Right Column: Account Metadata + Actions */}
                <div className="p-[24px] flex flex-col justify-between gap-[16px]">
                  <div className="space-y-[14px]">
                    {detailRows.map((row) => {
                      const fieldKey = `${bank.id}-${row.key}`;
                      const copied = copiedKey === fieldKey;
                      const showCopy = row.value !== '-';
                      return (
                        <div
                          key={row.key}
                          className="flex items-center justify-between gap-[10px] text-[14px] leading-[20px]"
                        >
                          <span className="font-semibold uppercase tracking-[0.56px] text-[#676B89]">
                            {row.label}
                          </span>
                          <span className="flex items-center gap-[8px] font-semibold text-[#20294C] min-w-0">
                            <span className="truncate">{row.value}</span>
                            {showCopy && (
                              <button
                                type="button"
                                aria-label={`Copy ${row.label}`}
                                onClick={() => copyValue(fieldKey, row.value)}
                                className="text-[#676B89] hover:text-[#20294C] shrink-0"
                              >
                                {copied ? (
                                  <Check className="w-[14px] h-[14px] text-[#42C251]" />
                                ) : (
                                  <Copy className="w-[14px] h-[14px]" />
                                )}
                              </button>
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="space-y-[10px] pt-[4px]">
                    <button
                      type="button"
                      onClick={() => copyAllDetails(bank)}
                      className="w-full h-[38px] rounded-[8px] border border-[#DDDFE9] bg-[#F0F1F5] hover:bg-[#DDDFE9] text-[14px] font-semibold text-[#20294C] transition"
                    >
                      {allCopied ? 'Copied!' : 'Copy all details'}
                    </button>

                    <button
                      type="button"
                      disabled={isPreparing}
                      onClick={() => downloadStatement(bank)}
                      className={`w-full h-[44px] rounded-[8px] border border-[#C7CBDB] bg-white hover:border-[#375390] text-[14px] font-bold uppercase tracking-[0.56px] flex items-center justify-center gap-[8px] transition ${
                        isPreparing ? 'text-[#676B89]' : 'text-[#20294C]'
                      }`}
                    >
                      {!isPreparing && <ReceiptText className="w-[16px] h-[16px]" />}
                      <span>{isPreparing ? 'PREPARING..' : 'DOWNLOAD STATEMENT'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
