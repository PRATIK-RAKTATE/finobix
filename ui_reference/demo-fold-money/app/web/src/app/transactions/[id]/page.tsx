'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import { TransactionLedger } from '@/components/TransactionLedger';
import { useAppStore } from '@/lib/api/store';

export default function TransactionDetailRoute() {
  const params = useParams<{ id: string }>();
  const { transactions } = useAppStore();

  return (
    <TransactionLedger
      mode="full"
      sourceTransactions={transactions}
      initialTxId={params.id}
    />
  );
}
