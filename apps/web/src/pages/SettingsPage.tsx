import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Download,
  KeyRound,
  LogOut,
  Mail,
  RefreshCw,
  Repeat,
  ShieldCheck,
  Trash2,
  Unplug,
} from 'lucide-react';
import { AccountsSection } from '../components/accounts/AccountsSection';
import { useToast } from '../components/Toast';
import {
  CategoryBadge,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  FINOBIX_INPUT_CLASS,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  FINOBIX_SELECT_CLASS,
  PageHeader,
  SkeletonRows,
} from '../components/ui';
import { api, ApiClientError, type ApiCategoryRule, type ApiEmailAccount } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatIstDateTime, formatRelativeTime } from '../lib/date';
import { invalidateFinanceQueries, queryKeys } from '../lib/queries';
import { useTheme, type ThemePreference } from '../lib/theme';

export function SettingsPage() {
  const { user, signOut, clearLocalSession } = useAuth();
  const { preference, setPreference } = useTheme();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  // Handle OAuth return query parameters (?gmail=connected | ?gmail=error&reason=...)
  useEffect(() => {
    const gmailParam = searchParams.get('gmail');
    if (!gmailParam) return;
    if (gmailParam === 'connected') {
      toast({
        title: 'Gmail connected',
        description: 'Initial email sync started in the background.',
        variant: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.emailAccounts });
      void invalidateFinanceQueries(queryClient);
    } else if (gmailParam === 'error') {
      const reason = searchParams.get('reason');
      toast({
        title: 'Gmail connection failed',
        description: reason || 'Authorization was cancelled or failed.',
        variant: 'error',
      });
    }
    const next = new URLSearchParams(searchParams);
    next.delete('gmail');
    next.delete('reason');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, toast, queryClient]);

  // ── Gmail state ──
  const [gmailNotConfigured, setGmailNotConfigured] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<ApiEmailAccount | null>(null);

  const emailAccountsQuery = useQuery({
    queryKey: queryKeys.emailAccounts,
    queryFn: async () => {
      try {
        setGmailNotConfigured(false);
        return await api.getEmailAccounts();
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'EMAIL_NOT_CONFIGURED') {
          setGmailNotConfigured(true);
          return [] as ApiEmailAccount[];
        }
        throw err;
      }
    },
    refetchInterval: (query) => {
      const hasSyncing = query.state.data?.some((a) => a.syncStatus === 'syncing');
      return hasSyncing ? 2000 : false;
    },
  });

  const connectGmailMutation = useMutation({
    mutationFn: () => api.createGmailOauthUrl('/settings'),
    onSuccess: ({ url }) => {
      window.location.assign(url);
    },
    onError: (err) => {
      if (err instanceof ApiClientError && err.code === 'EMAIL_NOT_CONFIGURED') {
        setGmailNotConfigured(true);
        toast({
          title: "Gmail connection isn't set up on this server",
          description: 'Google OAuth credentials are not configured.',
          variant: 'info',
        });
      } else {
        toast({
          title: 'Could not start Gmail OAuth',
          description: err instanceof ApiClientError ? err.detail : 'Request failed.',
          variant: 'error',
        });
      }
    },
  });

  const syncMutation = useMutation({
    mutationFn: (id: string) => api.syncEmailAccount(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.emailAccounts });
      await invalidateFinanceQueries(queryClient);
      toast({ title: 'Sync started', variant: 'info' });
    },
    onError: (err) => {
      toast({
        title: 'Sync failed',
        description: err instanceof ApiClientError ? err.detail : 'Could not trigger sync.',
        variant: 'error',
      });
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: (id: string) => api.disconnectEmailAccount(id),
    onSuccess: async () => {
      setDisconnectTarget(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.emailAccounts });
      toast({ title: 'Mailbox disconnected', variant: 'info' });
    },
    onError: (err) => {
      setDisconnectTarget(null);
      toast({
        title: 'Disconnect failed',
        description: err instanceof ApiClientError ? err.detail : 'Could not disconnect mailbox.',
        variant: 'error',
      });
    },
  });

  // ── Password change (§6) ──
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordFieldErrors, setPasswordFieldErrors] = useState<Record<string, string>>({});

  const passwordMutation = useMutation({
    mutationFn: () => api.changePassword({ currentPassword, newPassword }),
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      setPasswordError(null);
      setPasswordFieldErrors({});
      toast({
        title: 'Password updated',
        description: 'Other active sessions have been signed out.',
        variant: 'success',
      });
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        setPasswordFieldErrors(err.fieldErrors);
        setPasswordError(
          err.status === 404
            ? 'Password change endpoint is not available on this server yet.'
            : err.detail,
        );
      } else {
        setPasswordError('Could not change password.');
      }
    },
  });

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    const errs: Record<string, string> = {};
    if (!currentPassword) errs.currentPassword = 'Enter your current password.';
    if (newPassword.length < 8) errs.newPassword = 'New password must be at least 8 characters.';
    if (Object.keys(errs).length > 0) {
      setPasswordFieldErrors(errs);
      return;
    }
    setPasswordFieldErrors({});
    passwordMutation.mutate();
  };

  // ── Export data (§6) ──
  const [exportError, setExportError] = useState<string | null>(null);
  const exportMutation = useMutation({
    mutationFn: () => api.exportData(),
    onSuccess: (data) => {
      setExportError(null);
      const blob = new Blob([JSON.stringify({ data }, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'finobix-export.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast({ title: 'Export downloaded', description: 'Saved as finobix-export.json.', variant: 'success' });
    },
    onError: (err) => {
      const msg =
        err instanceof ApiClientError && err.status === 404
          ? 'Data export endpoint is not available on this server yet.'
          : err instanceof ApiClientError
            ? err.detail
            : 'Export failed.';
      setExportError(msg);
      toast({ title: 'Export unavailable', description: msg, variant: 'error' });
    },
  });

  // ── Category rules (§7) ──
  const categoryRulesQuery = useQuery({
    queryKey: queryKeys.categoryRules,
    queryFn: async (): Promise<{ supported: boolean; items: ApiCategoryRule[] }> => {
      try {
        const items = await api.getCategoryRules();
        return { supported: true, items };
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          return { supported: false, items: [] };
        }
        throw err;
      }
    },
    retry: false,
  });

  const deleteRuleMutation = useMutation({
    mutationFn: (id: string) => api.deleteCategoryRule(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.categoryRules });
      toast({ title: 'Category rule removed', variant: 'info' });
    },
    onError: (err) => {
      toast({
        title: 'Could not remove rule',
        description: err instanceof ApiClientError ? err.detail : 'Request failed.',
        variant: 'error',
      });
    },
  });

  // ── Delete account (§6) ──
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const deleteAccountMutation = useMutation({
    mutationFn: () => api.deleteAccount(deletePassword),
    onSuccess: () => {
      clearLocalSession(false);
      toast({ title: 'Account deleted', variant: 'info' });
      navigate('/login', { replace: true });
    },
    onError: (err) => {
      setDeleteError(
        err instanceof ApiClientError && err.status === 404
          ? 'Account deletion endpoint is not available on this server yet.'
          : err instanceof ApiClientError
            ? err.detail
            : 'Could not delete account.',
      );
    },
  });

  useEffect(() => {
    if (!deleteDialogOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleteAccountMutation.isPending) {
        setDeleteDialogOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteDialogOpen, deleteAccountMutation.isPending]);

  return (
    <div className="finobix-page-in mx-auto w-full max-w-4xl space-y-6">
      <PageHeader
        eyebrow="Preferences"
        title="Settings"
        subtitle="Manage your Gmail sync, account security, appearance, and privacy"
      />

      <AccountsSection />

      {/* Gmail Section */}
      <section id="gmail" className="finobix-card p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-[var(--color-ink-primary)]">
              <Mail className="h-4 w-4 text-[#42C251]" aria-hidden="true" />
              Gmail mailboxes
            </h2>
            <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
              Read-only connection that syncs bank alerts and payment receipts every 2 minutes.
            </p>
          </div>
          <button
            type="button"
            disabled={connectGmailMutation.isPending}
            onClick={() => connectGmailMutation.mutate()}
            className={FINOBIX_PRIMARY_BTN_CLASS}
          >
            <Mail className="h-4 w-4" aria-hidden="true" />
            {connectGmailMutation.isPending
              ? 'Connecting…'
              : (emailAccountsQuery.data?.length ?? 0) > 0
                ? 'Connect another Gmail'
                : 'Connect Gmail'}
          </button>
        </div>

        {gmailNotConfigured ? (
          <div className="mt-4 flex items-start gap-2.5 rounded-[10px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3.5 text-xs text-[var(--color-warning-text)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Gmail connection isn&apos;t set up on this server. Configure Google OAuth credentials in the backend environment to enable mailbox sync.
            </span>
          </div>
        ) : null}

        <div className="mt-5">
          {emailAccountsQuery.isError ? (
            <ErrorBanner
              title="Could not load connected mailboxes"
              message={
                emailAccountsQuery.error instanceof ApiClientError
                  ? emailAccountsQuery.error.detail
                  : 'Failed to load mailboxes.'
              }
              onRetry={() => void emailAccountsQuery.refetch()}
            />
          ) : emailAccountsQuery.isLoading ? (
            <div className="overflow-hidden rounded-[12px] border border-[var(--color-border-faded)]"><SkeletonRows rows={1} card={false} /></div>
          ) : (emailAccountsQuery.data?.length ?? 0) === 0 ? (
            <EmptyState
              icon={<Mail className="h-5 w-5" />}
              title="No Gmail accounts connected"
              description="Connect a Gmail account to automatically import bank alerts, card statements, and merchant receipts."
            />
          ) : (
            <ul className="divide-y divide-[var(--color-border-faded)] rounded-[12px] border border-[var(--color-border-faded)]">
              {emailAccountsQuery.data!.map((acc) => {
                const isSyncing = acc.syncStatus === 'syncing';
                return (
                  <li key={acc.id} className="flex flex-wrap items-center justify-between gap-4 p-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[var(--color-ink-primary)]">{acc.email}</span>
                        <span className="rounded-[4px] border border-[#42C251]/35 bg-[#42C251]/12 px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--color-positive-text)]">
                          {acc.status}
                        </span>
                        {isSyncing ? (
                          <span className="rounded-[4px] bg-[var(--color-surface-pill)] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--color-ink-primary)]">
                            Syncing…
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
                        Last sync:{' '}
                        {acc.lastSyncedAt ? (
                          <span title={formatIstDateTime(acc.lastSyncedAt)}>
                            {formatRelativeTime(acc.lastSyncedAt)} ({formatIstDateTime(acc.lastSyncedAt)})
                          </span>
                        ) : (
                          'Never'
                        )}
                      </p>
                      {acc.lastSyncError ? (
                        <p className="mt-1 text-xs text-[var(--color-danger-text)]">{acc.lastSyncError}</p>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isSyncing || syncMutation.isPending}
                        onClick={() => syncMutation.mutate(acc.id)}
                        className={FINOBIX_SECONDARY_BTN_CLASS}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        Sync now
                      </button>
                      <button
                        type="button"
                        onClick={() => setDisconnectTarget(acc)}
                        className="inline-flex h-[38px] items-center gap-1.5 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] transition hover:opacity-85"
                      >
                        <Unplug className="h-3.5 w-3.5" aria-hidden="true" />
                        Disconnect
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* Account & Security Section */}
      <section className="finobix-card space-y-6 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--color-border-faded)] pb-5">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[var(--color-ink-primary)]">Account</h2>
            <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">Your Finobix profile and session</p>
          </div>
          <button
            type="button"
            onClick={() => void signOut()}
            className={FINOBIX_SECONDARY_BTN_CLASS}
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Sign out
          </button>
        </div>

        {/* Profile & Theme */}
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label
              htmlFor="profile-name"
              className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
            >
              Name
            </label>
            <input
              id="profile-name"
              type="text"
              readOnly
              value={user?.name || '—'}
              className="mt-1.5 h-[42px] w-full rounded-[8px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-3 text-sm text-[var(--color-ink-secondary)]"
            />
          </div>
          <div>
            <label
              htmlFor="profile-email"
              className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
            >
              Email
            </label>
            <input
              id="profile-email"
              type="email"
              readOnly
              value={user?.email || ''}
              className="mt-1.5 h-[42px] w-full rounded-[8px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-3 text-sm text-[var(--color-ink-secondary)]"
            />
          </div>
          <div>
            <label
              className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
              htmlFor="theme-select"
            >
              Appearance
            </label>
            <select
              id="theme-select"
              value={preference}
              onChange={(e) => setPreference(e.target.value as ThemePreference)}
              className={`mt-1.5 ${FINOBIX_SELECT_CLASS}`}
            >
              <option value="system">System default</option>
              <option value="light">Light mode</option>
              <option value="dark">Dark mode</option>
            </select>
          </div>
        </div>

        {/* Change Password */}
        <div className="border-t border-[var(--color-border-faded)] pt-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--color-ink-primary)]">
            <KeyRound className="h-4 w-4 text-[var(--color-ink-secondary)]" aria-hidden="true" />
            Change password
          </h3>
          {passwordError ? (
            <div
              role="alert"
              className="mt-3 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--color-danger-text)]"
            >
              {passwordError}
            </div>
          ) : null}
          <form onSubmit={handlePasswordSubmit} className="mt-3 grid gap-3 sm:grid-cols-3 sm:items-end">
            <div>
              <label
                className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                htmlFor="curr-pw"
              >
                Current password
              </label>
              <input
                id="curr-pw"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
              />
              {passwordFieldErrors.currentPassword ? (
                <p className="mt-1 text-xs text-[var(--color-danger-text)]">
                  {passwordFieldErrors.currentPassword}
                </p>
              ) : null}
            </div>
            <div>
              <label
                className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                htmlFor="new-pw"
              >
                New password
              </label>
              <input
                id="new-pw"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="At least 8 characters"
                className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
              />
              {passwordFieldErrors.newPassword ? (
                <p className="mt-1 text-xs text-[var(--color-danger-text)]">
                  {passwordFieldErrors.newPassword}
                </p>
              ) : null}
            </div>
            <div>
              <button
                type="submit"
                disabled={passwordMutation.isPending}
                className={`h-[42px] w-full ${FINOBIX_PRIMARY_BTN_CLASS}`}
              >
                {passwordMutation.isPending ? 'Updating…' : 'Update password'}
              </button>
            </div>
          </form>
        </div>

        {/* Export & Delete */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--color-border-faded)] pt-5">
          <div>
            <h3 className="text-sm font-semibold text-[var(--color-ink-primary)]">Export or delete data</h3>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              Download all your transactions, balances, and captures as JSON, or permanently delete your account.
            </p>
            {exportError ? (
              <p className="mt-1 text-xs text-[var(--color-danger-text)]">{exportError}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={exportMutation.isPending}
              onClick={() => exportMutation.mutate()}
              className={FINOBIX_SECONDARY_BTN_CLASS}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {exportMutation.isPending ? 'Exporting…' : 'Export data'}
            </button>
            <button
              type="button"
              onClick={() => {
                setDeleteError(null);
                setDeletePassword('');
                setDeleteDialogOpen(true);
              }}
              className="inline-flex h-[38px] items-center gap-1.5 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)] transition hover:opacity-85"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete account
            </button>
          </div>
        </div>
      </section>

      {/* Category Rules Section */}
      <section className="finobix-card p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-[var(--color-ink-primary)]">
              <Repeat className="h-4 w-4 text-[#42C251]" aria-hidden="true" />
              Payee &amp; number category rules
            </h2>
            <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
              Automatic rules created from any transaction drawer so future payments from a person or number use your chosen category.
            </p>
          </div>
        </div>

        <div className="mt-4">
          {categoryRulesQuery.isError ? (
            <ErrorBanner
              title="Could not load category rules"
              message={
                categoryRulesQuery.error instanceof ApiClientError
                  ? categoryRulesQuery.error.detail
                  : 'Failed to load category rules.'
              }
              onRetry={() => void categoryRulesQuery.refetch()}
            />
          ) : categoryRulesQuery.isLoading ? (
            <div className="overflow-hidden rounded-[12px] border border-[var(--color-border-faded)]"><SkeletonRows rows={1} card={false} /></div>
          ) : !categoryRulesQuery.data?.supported ? (
            <div className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3.5 text-xs text-[var(--color-ink-secondary)]">
              Saved auto-rules for future payments will appear here once{' '}
              <code className="font-mono">/v1/category-rules</code> is enabled on the backend. You can still update all past transactions from any transaction drawer right now.
            </div>
          ) : categoryRulesQuery.data.items.length === 0 ? (
            <EmptyState
              icon={<Repeat className="h-5 w-5" />}
              title="No category rules yet"
              description="Open any transaction and check “Always categorize future payments from this person/number” to create a rule."
            />
          ) : (
            <ul className="divide-y divide-[var(--color-border-faded)] rounded-[12px] border border-[var(--color-border-faded)]">
              {categoryRulesQuery.data.items.map((rule) => (
                <li key={rule.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="truncate text-sm font-medium text-[var(--color-ink-primary)]">
                      {rule.matchValue}
                    </span>
                    <CategoryBadge categoryId={rule.categoryId} />
                  </div>
                  <button
                    type="button"
                    disabled={deleteRuleMutation.isPending}
                    onClick={() => deleteRuleMutation.mutate(rule.id)}
                    className="inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1.5 text-xs font-semibold text-[var(--color-danger-text)] transition hover:bg-[var(--color-danger-bg)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Privacy Section */}
      <section className="finobix-card p-6">
        <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-[var(--color-ink-primary)]">
          <ShieldCheck className="h-4 w-4 text-[#42C251]" aria-hidden="true" />
          Privacy &amp; data access
        </h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="rounded-[12px] border border-[#42C251]/30 bg-[#42C251]/8 p-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-positive-text)]">
              What Finobix reads
            </h3>
            <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--color-ink-primary)]">
              <li>• Bank and card SMS alerts on your Android phone, filtered by recognized bank sender IDs.</li>
              <li>• Only bank, card, bill, and payment emails from Gmail via read-only OAuth access.</li>
              <li>• Receipts and text entries you explicitly upload or paste here.</li>
            </ul>
          </div>
          <div className="rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
              What is never read
            </h3>
            <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
              <li>• OTPs, personal chats, or your full SMS inbox.</li>
              <li>• Personal emails, newsletters, or non-financial threads in Gmail.</li>
              <li>• You can revoke Gmail or Android SMS access at any time; stored tokens are deleted on disconnect.</li>
            </ul>
          </div>
        </div>
      </section>

      {/* Disconnect Gmail confirm */}
      <ConfirmDialog
        open={Boolean(disconnectTarget)}
        title="Disconnect Gmail mailbox?"
        description={`This will stop syncing ${disconnectTarget?.email ?? ''} and revoke and delete its stored OAuth tokens. Existing transactions will remain.`}
        confirmLabel="Disconnect"
        destructive
        isPending={disconnectMutation.isPending}
        onConfirm={() => {
          if (disconnectTarget) disconnectMutation.mutate(disconnectTarget.id);
        }}
        onCancel={() => setDisconnectTarget(null)}
      />

      {/* Delete Account Modal */}
      {deleteDialogOpen
        ? createPortal(
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center bg-[#20294C]/40 p-4 backdrop-blur-xs"
              onClick={() => {
                if (!deleteAccountMutation.isPending) setDeleteDialogOpen(false);
              }}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="del-account-title"
                className="finobix-card-elevated w-full max-w-md p-6"
                onClick={(e) => e.stopPropagation()}
              >
                <h3
                  id="del-account-title"
                  className="text-base font-semibold text-[var(--color-ink-primary)]"
                >
                  Delete your account?
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                  This permanently deletes your profile, transactions, balances, uploaded receipts, and connected Gmail tokens. This action cannot be undone.
                </p>
                {deleteError ? (
                  <div
                    role="alert"
                    className="mt-3 rounded-[8px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2 text-xs text-[var(--color-danger-text)]"
                  >
                    {deleteError}
                  </div>
                ) : null}
                <div className="mt-4">
                  <label
                    className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                    htmlFor="del-pw"
                  >
                    Confirm your password
                  </label>
                  <input
                    id="del-pw"
                    type="password"
                    value={deletePassword}
                    onChange={(e) => setDeletePassword(e.target.value)}
                    placeholder="Enter password"
                    className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                  />
                </div>
                <div className="mt-5 flex justify-end gap-2.5">
                  <button
                    type="button"
                    disabled={deleteAccountMutation.isPending}
                    onClick={() => setDeleteDialogOpen(false)}
                    className={FINOBIX_SECONDARY_BTN_CLASS}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!deletePassword || deleteAccountMutation.isPending}
                    onClick={() => deleteAccountMutation.mutate()}
                    className="inline-flex h-[38px] items-center justify-center rounded-[8px] bg-[#C72E35] px-4 text-xs font-semibold uppercase tracking-[0.04em] text-white transition hover:bg-[#a62228] disabled:opacity-50"
                  >
                    {deleteAccountMutation.isPending ? 'Deleting…' : 'Delete everything'}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
