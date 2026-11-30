'use client';

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { TransactionLedger } from '@/components/TransactionLedger';
import { useAppStore } from '@/lib/api/store';

function TransactionsContent() {
  const searchParams = useSearchParams();
  const { transactions } = useAppStore();

  const initialUntagged = searchParams.get('untagged') === 'true';
  const initialTxId = searchParams.get('tx');

  return (
    <TransactionLedger
      mode="full"
      sourceTransactions={transactions}
      initialUntagged={initialUntagged}
      initialTxId={initialTxId}
    />
  );
}

export default function TransactionsPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-[16px] border border-[#C7CBDB] bg-[#E6E7EE]/55 p-[24px] text-[#676B89]">
          Loading transactions…
        </div>
      }
    >
      <TransactionsContent />
    </Suspense>
  );
}
