import { Suspense, useEffect, useState, type ComponentProps } from 'react';
import { lazyPart } from '../lib/pages';
import type { TransactionDrawer } from './TransactionDrawer';

const Drawer = lazyPart('transaction', () => import('./TransactionDrawer').then((m) => m.TransactionDrawer));

/** The transaction drawer in its own file, fetched shortly after the page so the first click opens at once. */
export function LazyTransactionDrawer(props: ComponentProps<typeof TransactionDrawer>) {
  useEffect(() => {
    const timer = window.setTimeout(Drawer.preload, 1200);
    return () => window.clearTimeout(timer);
  }, []);
  // Stays mounted after the first opening; the drawer itself shows nothing without a transaction.
  const [opened, setOpened] = useState(false);
  if (props.transaction && !opened) setOpened(true);
  if (!opened) return null;
  return (
    <Suspense fallback={null}>
      <Drawer.Component {...props} />
    </Suspense>
  );
}
