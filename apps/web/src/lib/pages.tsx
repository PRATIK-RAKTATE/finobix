import { createElement, lazy, useEffect, useState, useSyncExternalStore, type ComponentType } from 'react';
import { boot } from './boot';

/** One file per page: loaded on first visit, or earlier when a link to it is hovered, focused or touched. */

const RELOADED_KEY = 'finobix_reloaded_page';

// Files a page on screen is waiting for. Early loads are not counted.
let waiting = 0;
const listeners = new Set<() => void>();
function setWaiting(change: 1 | -1) {
  waiting += change;
  // Later, because React starts these loads while it renders.
  queueMicrotask(() => listeners.forEach((l) => l()));
}

export function usePageFileLoading(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => waiting > 0,
  );
}

/**
 * A page file that cannot be loaded is mostly one that a new deploy replaced: reload to get the new app.
 * Once per page only. If it fails again, the error goes to the error boundary.
 */
function recover(name: string, error: unknown): Promise<never> {
  try {
    if (navigator.onLine === false || sessionStorage.getItem(RELOADED_KEY) === name) throw error;
    sessionStorage.setItem(RELOADED_KEY, name);
    // Without storage we could not tell a second failure from the first, so do not reload.
    if (sessionStorage.getItem(RELOADED_KEY) !== name) throw error;
  } catch {
    return Promise.reject(error);
  }
  window.location.reload();
  return new Promise<never>(() => {});
}

function clearReloaded(name: string) {
  try {
    if (sessionStorage.getItem(RELOADED_KEY) === name) sessionStorage.removeItem(RELOADED_KEY);
  } catch {
    // Storage is blocked; nothing was saved.
  }
}

interface Loadable<P extends object> {
  Component: ComponentType<P>;
  /** Fetch the file now; a failure is ignored and tried again on the real visit. */
  preload: () => void;
}

/** A component in its own file. */
export function lazyPart<P extends object>(name: string, load: () => Promise<ComponentType<P>>): Loadable<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const get = () =>
    (pending ??= load().then(
      (component) => {
        clearReloaded(name);
        return (loaded = component);
      },
      (error: unknown) => {
        pending = null;
        throw error;
      },
    ));

  const Lazy = lazy(async () => {
    setWaiting(1);
    try {
      return { default: await get().catch((error: unknown) => recover(name, error)) };
    } finally {
      setWaiting(-1);
    }
  }) as unknown as ComponentType<P>;

  function Part(props: P) {
    // Fixed on first render, so a component never swaps type and loses its state.
    const [Ready] = useState(() => loaded);
    return createElement(Ready ?? Lazy, props);
  }

  return { Component: Part, preload: () => void get().catch(() => {}) };
}

/** A lazy part that is a whole page: sets the tab title and ends the start screen once it is shown. */
function page<P extends object>(title: string, load: () => Promise<ComponentType<P>>): Loadable<P> {
  const { Component, preload } = lazyPart(title, load);
  function Page(props: P) {
    useEffect(() => {
      document.title = `${title} · Finobix`;
      boot.done();
    }, []);
    return <Component {...props} />;
  }
  return { Component: Page, preload };
}

const auth = () => import('../pages/AuthPage').then((m) => m.AuthPage);
const legal = () => import('../pages/legal/LegalPages');

export const pages = {
  login: page('Sign in', auth),
  register: page('Create account', auth),
  privacy: page('Privacy policy', () => legal().then((m) => m.PrivacyPage)),
  terms: page('Terms of service', () => legal().then((m) => m.TermsPage)),
  home: page('Home', () => import('../pages/DashboardPage').then((m) => m.DashboardPage)),
  transactions: page('Transactions', () => import('../pages/TransactionsPage').then((m) => m.TransactionsPage)),
  add: page('Add transaction', () => import('../pages/AddPage').then((m) => m.AddPage)),
  mails: page('Mails', () => import('../pages/MailsPage').then((m) => m.MailsPage)),
  statements: page('Statements', () => import('../pages/StatementsPage').then((m) => m.StatementsPage)),
  statement: page('Statement', () => import('../pages/StatementDetailPage').then((m) => m.StatementDetailPage)),
  ai: page('AI activity', () => import('../pages/AiActivityPage').then((m) => m.AiActivityPage)),
  setup: page('Set up', () => import('../pages/SetupPage').then((m) => m.SetupPage)),
  settings: page('Settings', () => import('../pages/SettingsPage').then((m) => m.SettingsPage)),
  scan: page('Advanced scanning', () => import('../pages/AdvancedScanningPage').then((m) => m.AdvancedScanningPage)),
};

const PUBLIC_PATHS: Record<string, { preload: () => void }> = {
  '/login': pages.login,
  '/register': pages.register,
  '/privacy': pages.privacy,
  '/terms': pages.terms,
};

const PRIVATE_PATHS: Record<string, { preload: () => void }> = {
  '/': pages.home,
  '/transactions': pages.transactions,
  '/review': pages.transactions,
  '/add': pages.add,
  '/mails': pages.mails,
  '/statements': pages.statements,
  '/ai': pages.ai,
  '/setup': pages.setup,
  '/settings': pages.settings,
  '/advanced_scanning': pages.scan,
};

export function isPublicPath(pathname: string): boolean {
  return pathname in PUBLIC_PATHS;
}

/** Fetches the file of the page at this path. It holds code only, never data. */
export function preloadPath(pathname: string): void {
  const path = pathname.replace(/(.)\/+$/, '$1');
  (PUBLIC_PATHS[path] ?? PRIVATE_PATHS[path] ?? (path.startsWith('/statements/') ? pages.statement : null))?.preload();
}

/** Loads a page's file as soon as a link to it is hovered, focused or touched. */
export function preloadOnIntent(): void {
  const onIntent = (e: Event) => {
    const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (link && link.origin === window.location.origin) preloadPath(link.pathname);
  };
  for (const type of ['pointerover', 'focusin', 'touchstart']) {
    document.addEventListener(type, onIntent, { passive: true });
  }
}
