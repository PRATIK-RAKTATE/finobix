'use client';

import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import {
  CASH_FLOW_MONTHS,
  INITIAL_BANKS,
  INITIAL_CARD_TRANSACTIONS,
  INITIAL_CREDIT_CARDS,
  INITIAL_TRANSACTIONS,
  SPENDING_MONTHS,
} from './mockData';
import type {
  BankAccount,
  BankId,
  CashFlowMonth,
  CreditCard,
  SpendingMonth,
  Transaction,
} from './types';

interface PersistedState {
  hideData: boolean;
  darkMode: boolean;
  onboardingDone: boolean;
  txnOnboardingDone: boolean;
  selectedBankIds: BankId[];
  transactions: Transaction[];
  cardTransactions: Transaction[];
}

interface AppContextValue {
  hydrated: boolean;
  hideData: boolean;
  toggleHideData: () => void;
  darkMode: boolean;
  toggleDarkMode: () => void;
  onboardingDone: boolean;
  completeOnboarding: () => void;
  resetOnboarding: () => void;
  txnOnboardingDone: boolean;
  completeTxnOnboarding: () => void;
  banks: BankAccount[];
  selectedBankIds: BankId[];
  toggleBankSelection: (id: BankId) => void;
  cashFlowMonths: CashFlowMonth[];
  spendingMonths: SpendingMonth[];
  transactions: Transaction[];
  cardTransactions: Transaction[];
  creditCards: CreditCard[];
  updateTransactionTag: (id: string, tag: string | null) => void;
  updateTransactionMerchant: (id: string, merchant: string) => void;
  toggleTransactionBookmark: (id: string) => void;
  toggleTransactionExcluded: (id: string) => void;
  updateTransactionNotes: (id: string, notes: string) => void;
  bulkUpdateTransactions: (
    ids: string[],
    patch: { tag?: string | null; merchant?: string }
  ) => void;
  resetAllDemoData: () => void;
}

const STORAGE_KEY = 'kova-demo-state-v1';

const DEFAULT_PERSISTED: PersistedState = {
  hideData: false,
  darkMode: false,
  onboardingDone: false,
  txnOnboardingDone: false,
  selectedBankIds: INITIAL_BANKS.map((b) => b.id),
  transactions: INITIAL_TRANSACTIONS,
  cardTransactions: INITIAL_CARD_TRANSACTIONS,
};

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const [state, setState] = useState<PersistedState>(DEFAULT_PERSISTED);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const onboardLS = localStorage.getItem('onboarding');
      const txnOnboardLS = localStorage.getItem('txn-onboarding');
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedState>;
        setState((prev) => ({
          ...prev,
          ...parsed,
          onboardingDone: parsed.onboardingDone ?? onboardLS === '1',
          txnOnboardingDone: parsed.txnOnboardingDone ?? txnOnboardLS === '1',
        }));
      } else {
        setState((prev) => ({
          ...prev,
          onboardingDone: onboardLS === '1',
          txnOnboardingDone: txnOnboardLS === '1',
        }));
      }
    } catch {
      // Ignore corrupt storage
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      localStorage.setItem('onboarding', state.onboardingDone ? '1' : '0');
      localStorage.setItem('txn-onboarding', state.txnOnboardingDone ? '1' : '0');
    } catch {
      // Ignore quota errors
    }
  }, [state, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    document.body.classList.toggle('dark', state.darkMode);
  }, [state.darkMode, hydrated]);

  // Global Shift + D shortcut matching reference privacy mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target &&
        ((target.tagName === 'INPUT' &&
          !['checkbox', 'radio', 'button', 'submit'].includes(
            (target as HTMLInputElement).type
          )) ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      if (isTextInput) return;
      if (e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setState((prev) => ({ ...prev, hideData: !prev.hideData }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      hydrated,
      hideData: state.hideData,
      toggleHideData: () => setState((p) => ({ ...p, hideData: !p.hideData })),
      darkMode: state.darkMode,
      toggleDarkMode: () => setState((p) => ({ ...p, darkMode: !p.darkMode })),
      onboardingDone: state.onboardingDone,
      completeOnboarding: () => setState((p) => ({ ...p, onboardingDone: true })),
      resetOnboarding: () =>
        setState((p) => ({ ...p, onboardingDone: false, txnOnboardingDone: false })),
      txnOnboardingDone: state.txnOnboardingDone,
      completeTxnOnboarding: () =>
        setState((p) => ({ ...p, txnOnboardingDone: true })),
      banks: INITIAL_BANKS,
      selectedBankIds: state.selectedBankIds,
      toggleBankSelection: (id) =>
        setState((p) => {
          const exists = p.selectedBankIds.includes(id);
          const next = exists
            ? p.selectedBankIds.filter((x) => x !== id)
            : [...p.selectedBankIds, id];
          return { ...p, selectedBankIds: next };
        }),
      cashFlowMonths: CASH_FLOW_MONTHS,
      spendingMonths: SPENDING_MONTHS,
      transactions: state.transactions,
      cardTransactions: state.cardTransactions,
      creditCards: INITIAL_CREDIT_CARDS,
      updateTransactionTag: (id, tag) =>
        setState((p) => ({
          ...p,
          transactions: p.transactions.map((t) => (t.id === id ? { ...t, tag } : t)),
          cardTransactions: p.cardTransactions.map((t) =>
            t.id === id ? { ...t, tag } : t
          ),
        })),
      updateTransactionMerchant: (id, merchant) =>
        setState((p) => ({
          ...p,
          transactions: p.transactions.map((t) =>
            t.id === id ? { ...t, merchant } : t
          ),
          cardTransactions: p.cardTransactions.map((t) =>
            t.id === id ? { ...t, merchant } : t
          ),
        })),
      toggleTransactionBookmark: (id) =>
        setState((p) => ({
          ...p,
          transactions: p.transactions.map((t) =>
            t.id === id ? { ...t, bookmarked: !t.bookmarked } : t
          ),
          cardTransactions: p.cardTransactions.map((t) =>
            t.id === id ? { ...t, bookmarked: !t.bookmarked } : t
          ),
        })),
      toggleTransactionExcluded: (id) =>
        setState((p) => ({
          ...p,
          transactions: p.transactions.map((t) =>
            t.id === id
              ? { ...t, excludedFromCashFlow: !t.excludedFromCashFlow }
              : t
          ),
          cardTransactions: p.cardTransactions.map((t) =>
            t.id === id
              ? { ...t, excludedFromCashFlow: !t.excludedFromCashFlow }
              : t
          ),
        })),
      updateTransactionNotes: (id, notes) =>
        setState((p) => ({
          ...p,
          transactions: p.transactions.map((t) => (t.id === id ? { ...t, notes } : t)),
          cardTransactions: p.cardTransactions.map((t) =>
            t.id === id ? { ...t, notes } : t
          ),
        })),
      bulkUpdateTransactions: (ids, patch) =>
        setState((p) => {
          const idSet = new Set(ids);
          const apply = (list: Transaction[]) =>
            list.map((t) =>
              idSet.has(t.id)
                ? {
                    ...t,
                    ...(patch.tag !== undefined ? { tag: patch.tag } : {}),
                    ...(patch.merchant !== undefined ? { merchant: patch.merchant } : {}),
                  }
                : t
            );
          return {
            ...p,
            transactions: apply(p.transactions),
            cardTransactions: apply(p.cardTransactions),
          };
        }),
      resetAllDemoData: () =>
        setState({
          ...DEFAULT_PERSISTED,
          onboardingDone: true,
          txnOnboardingDone: true,
        }),
    }),
    [hydrated, state]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useAppStore() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useAppStore must be used within AppProvider');
  return ctx;
}
