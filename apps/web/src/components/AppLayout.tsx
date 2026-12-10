import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import {
  CheckSquare,
  FileText,
  Landmark,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Moon,
  PlusCircle,
  ReceiptText,
  Settings,
  Sparkles,
  Sun,
  UserCircle2,
  X,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { refreshCategories } from '../lib/categories';
import { useNeedsReviewTransactions } from '../lib/queries';
import { useTheme } from '../lib/theme';

const NAV_ITEMS = [
  { to: '/', label: 'HOME', mobileLabel: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/transactions', label: 'TRANSACTIONS', mobileLabel: 'Transactions', icon: ReceiptText },
  { to: '/review', label: 'REVIEW', mobileLabel: 'Needs review', icon: CheckSquare, showReviewBadge: true },
  { to: '/add', label: 'ADD', mobileLabel: 'Add entry', icon: PlusCircle },
  { to: '/mails', label: 'MAILS', mobileLabel: 'Mails', icon: Mail },
  { to: '/statements', label: 'STATEMENTS', mobileLabel: 'Upload statements', icon: FileText },
  { to: '/ai', label: 'AI ACTIVITY', mobileLabel: 'AI activity', icon: Sparkles },
  { to: '/settings', label: 'SETTINGS', mobileLabel: 'Settings', icon: Settings },
];

export function FinobixBrandMark({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
      <circle cx="16" cy="16" r="12.5" stroke="currentColor" strokeWidth="2.2" />
      <path
        d="M12.5 11.5H20.5M12.5 16H18.5M12.5 11.5V21"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="20.5" cy="20" r="2" fill="#42C251" />
    </svg>
  );
}

export function AppLayout() {
  const { user, signOut } = useAuth();
  // Admins can rename / add categories; load the live list once signed in.
  useEffect(() => {
    void refreshCategories();
  }, []);
  const { resolvedTheme, toggleTheme } = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);

  const reviewQuery = useNeedsReviewTransactions();
  const reviewCount = reviewQuery.data?.items.length ?? 0;
  const reviewHasMore = reviewQuery.data?.pagination.hasMore ?? false;
  const reviewBadgeLabel = reviewHasMore ? `${reviewCount}+` : String(reviewCount);

  useEffect(() => {
    if (!mobileMenuOpen && !userMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        setUserMenuOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (userMenuOpen && userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [mobileMenuOpen, userMenuOpen]);

  return (
    <div className="dottedBg relative flex min-h-screen flex-col text-[var(--color-ink-primary)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-[8px] focus:bg-[#20294C] focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:text-white focus:shadow-lg"
      >
        Skip to content
      </a>

      {/* Desktop / Laptop Top Navigation Bar matching ui_reference (>= 1024px) */}
      <header className="finobix-container hidden px-4 pt-6 pb-2 lg:block min-[1336px]:px-0">
        <div className="flex items-center justify-between gap-3">
          {/* Left cluster: Brand emblem + compact theme switch pill */}
          <div className="flex shrink-0 items-center gap-2">
            <div className="rounded-full bg-[var(--color-surface-pill)] p-[7px]">
              <Link
                to="/"
                aria-label="Finobix Home"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle transition hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
              >
                <FinobixBrandMark className="h-6 w-6" />
              </Link>
            </div>

            <div className="rounded-[10px] bg-[var(--color-surface-pill)] p-[6px]">
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                title={resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                className="flex h-[36px] items-center gap-2 rounded-[6px] bg-[var(--color-surface)] px-2.5 text-[var(--color-ink-secondary)] shadow-subtle transition hover:text-[var(--color-ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
              >
                <Sun
                  className={`h-3.5 w-3.5 ${
                    resolvedTheme === 'light' ? 'text-[var(--color-ink-primary)]' : 'text-[var(--color-ink-soft)]'
                  }`}
                />
                <span className="flex h-[14px] w-[26px] items-center rounded-full bg-[var(--color-border)] p-[2px] transition">
                  <span
                    className={`h-[10px] w-[10px] rounded-full transition-transform ${
                      resolvedTheme === 'dark'
                        ? 'translate-x-[12px] bg-[#20294C] dark:bg-white'
                        : 'translate-x-0 bg-[var(--color-ink-secondary)]'
                    }`}
                  />
                </span>
                <Moon
                  className={`h-3.5 w-3.5 ${
                    resolvedTheme === 'dark' ? 'text-[var(--color-ink-primary)]' : 'text-[var(--color-ink-soft)]'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Right cluster: Segmented Pill Navigation + Profile Menu */}
          <div className="flex min-w-0 items-center gap-2">
            <nav
              aria-label="Primary navigation"
              className="flex items-center gap-1.5 rounded-[10px] bg-[var(--color-surface-pill)] p-[6px]"
            >
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      `inline-flex h-[36px] shrink-0 items-center gap-1.5 rounded-[6px] px-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] xl:px-3.5 xl:text-[12px] ${
                        isActive
                          ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                          : 'bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle hover:shadow-control'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <Icon className="h-[15px] w-[15px] shrink-0" strokeWidth={1.85} aria-hidden="true" />
                        <span className="whitespace-nowrap">{item.label}</span>
                        {item.showReviewBadge && reviewCount > 0 ? (
                          <span
                            aria-label={`${reviewBadgeLabel} items need review`}
                            className={`ml-0.5 rounded-full px-1.5 py-[1px] text-[10px] font-bold tabular-nums ${
                              isActive
                                ? 'bg-white text-[#20294C] dark:bg-[#20294C] dark:text-white'
                                : 'bg-[#20294C] text-white dark:bg-white dark:text-[#20294C]'
                            }`}
                          >
                            {reviewBadgeLabel}
                          </span>
                        ) : null}
                      </>
                    )}
                  </NavLink>
                );
              })}
            </nav>

            {/* User Circle Button & Dropdown */}
            <div className="relative shrink-0" ref={userMenuRef}>
              <div className="rounded-full bg-[var(--color-surface-pill)] p-[7px]">
                <button
                  type="button"
                  onClick={() => setUserMenuOpen((v) => !v)}
                  aria-label="Open account menu"
                  aria-expanded={userMenuOpen}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle transition hover:shadow-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                >
                  <UserCircle2 className="h-[22px] w-[22px]" strokeWidth={1.7} />
                </button>
              </div>

              {userMenuOpen ? (
                <div
                  role="menu"
                  className="absolute right-0 z-50 mt-2 w-64 overflow-hidden rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] shadow-popover"
                >
                  <div className="border-b border-[var(--color-border-faded)] px-4 py-3">
                    <p className="truncate text-sm font-semibold text-[var(--color-ink-primary)]">
                      {user?.name || 'Finobix User'}
                    </p>
                    <p className="truncate text-xs text-[var(--color-ink-secondary)]">{user?.email}</p>
                  </div>
                  <Link
                    to="/settings"
                    role="menuitem"
                    onClick={() => setUserMenuOpen(false)}
                    className="flex w-full items-center gap-2.5 border-b border-[var(--color-border-faded)] px-4 py-3 text-left text-[12px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-primary)] transition hover:bg-[var(--color-surface-subtle)]"
                  >
                    <Landmark className="h-4 w-4 text-[var(--color-ink-secondary)]" />
                    <span>Gmail &amp; Settings</span>
                  </Link>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      toggleTheme();
                      setUserMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2.5 border-b border-[var(--color-border-faded)] px-4 py-3 text-left text-[12px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-primary)] transition hover:bg-[var(--color-surface-subtle)]"
                  >
                    {resolvedTheme === 'dark' ? (
                      <Sun className="h-4 w-4 text-[var(--color-ink-secondary)]" />
                    ) : (
                      <Moon className="h-4 w-4 text-[var(--color-ink-secondary)]" />
                    )}
                    <span>{resolvedTheme === 'dark' ? 'Light appearance' : 'Dark appearance'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenuOpen(false);
                      void signOut();
                    }}
                    className="flex w-full items-center gap-2.5 px-4 py-3 text-left text-[12px] font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] transition hover:bg-[var(--color-danger-bg)]"
                  >
                    <LogOut className="h-4 w-4" />
                    <span>Sign out</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </header>

      {/* Mobile & Tablet Header (< 1024px) */}
      <header className="sticky top-0 z-30 border-b border-[var(--color-border-faded)] bg-[var(--color-canvas)]/92 backdrop-blur-md lg:hidden">
        <div className="flex items-center justify-between px-4 py-3">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--color-border-faded)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle">
              <FinobixBrandMark className="h-5 w-5" />
            </span>
            <div>
              <span className="text-[15px] font-bold tracking-tight text-[var(--color-ink-primary)]">Finobix</span>
              <span className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                Private Ledger
              </span>
            </div>
          </Link>

          <div className="flex items-center gap-2">
            <Link
              to="/add"
              aria-label="Add transaction"
              className="flex h-9 items-center gap-1 rounded-[8px] bg-[#20294C] px-3 text-[11px] font-semibold uppercase tracking-[0.04em] text-white shadow-control dark:bg-white dark:text-[#20294C]"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              <span>Add</span>
            </Link>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              className="flex h-9 w-9 items-center justify-center rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle"
            >
              {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              aria-expanded={mobileMenuOpen}
              className="relative flex h-9 w-9 items-center justify-center rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
              {reviewCount > 0 && !mobileMenuOpen ? (
                <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-[var(--color-danger-text)] ring-2 ring-[var(--color-surface)]" />
              ) : null}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile / Tablet Navigation Drawer */}
      {mobileMenuOpen ? (
        <div
          className="fixed inset-0 z-40 bg-[#20294C]/35 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            className="flex h-full w-72 flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)] shadow-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border-faded)] px-5 py-4">
              <div className="flex items-center gap-2.5">
                <FinobixBrandMark className="h-6 w-6 text-[var(--color-ink-primary)]" />
                <div>
                  <p className="text-sm font-bold text-[var(--color-ink-primary)]">Finobix</p>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                    Personal Finance
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close menu"
                className="rounded-[8px] border border-[var(--color-border-faded)] p-1.5 text-[var(--color-ink-secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav aria-label="Mobile navigation" className="flex-1 space-y-1.5 p-3">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    onClick={() => setMobileMenuOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center justify-between rounded-[8px] px-3.5 py-2.5 text-[13px] font-semibold uppercase tracking-[0.04em] transition ${
                        isActive
                          ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                          : 'text-[var(--color-ink-primary)] hover:bg-[var(--color-surface-subtle)]'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <span className="flex items-center gap-3">
                          <Icon className="h-4 w-4" strokeWidth={1.85} />
                          <span>{item.mobileLabel}</span>
                        </span>
                        {item.showReviewBadge && reviewCount > 0 ? (
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                              isActive
                                ? 'bg-white text-[#20294C] dark:bg-[#20294C] dark:text-white'
                                : 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]'
                            }`}
                          >
                            {reviewBadgeLabel}
                          </span>
                        ) : null}
                      </>
                    )}
                  </NavLink>
                );
              })}
            </nav>

            <div className="border-t border-[var(--color-border-faded)] p-4">
              <div className="mb-3 rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-3 py-2.5">
                <p className="truncate text-sm font-semibold text-[var(--color-ink-primary)]">
                  {user?.name || 'Finobix User'}
                </p>
                <p className="truncate text-xs text-[var(--color-ink-secondary)]">{user?.email}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  void signOut();
                }}
                className="flex w-full items-center justify-center gap-2 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2.5 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)]"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Main Content */}
      <main id="main-content" className="finobix-container flex-1 px-4 py-6 sm:px-6 md:py-7 min-[1336px]:px-0">
        <Outlet />
      </main>
    </div>
  );
}
