import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Coins,
  Cpu,
  ExternalLink,
  Image as ImageIcon,
  MessageSquareText,
  Tags,
  X,
} from 'lucide-react';
import { AiSettingsPanel } from '../components/AiSettingsPanel';
import { FreeModelsSwitch } from '../components/FreeModelsSwitch';
import { CaptureImage } from '../components/CaptureImage';
import { EmailsSection } from '../components/EmailsSection';
import { TransactionDrawer } from '../components/TransactionDrawer';
import {
  EmptyState,
  ErrorBanner,
  FINOBIX_SECONDARY_BTN_CLASS,
  FINOBIX_SELECT_CLASS,
  PageHeader,
  Skeleton,
  SkeletonRows,
  SkeletonTiles,
} from '../components/ui';
import { api, type AiCallKind, type ApiAiCall, type ApiAiCallDetail, type ApiTransaction } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatIstDateTime, formatRelativeTime, getCurrentMonthRange } from '../lib/date';

const KIND_LABELS: Record<AiCallKind, string> = {
  categorize: 'Categorize spend',
  sms: 'Read bank SMS',
  email: 'Read email',
  capture_text: 'Read pasted text',
  capture_image: 'Read receipt image',
  itr_extract: 'Read ITR bill',
  itr_statement: 'Read statement',
  itr_tiebreak: 'Match bill to statement',
  mail_classify: 'Sort mail',
  mail_extract: 'Read finance mail',
};

const KIND_ICONS: Record<AiCallKind, typeof Tags> = {
  categorize: Tags,
  sms: MessageSquareText,
  email: MessageSquareText,
  capture_text: MessageSquareText,
  capture_image: ImageIcon,
  itr_extract: MessageSquareText,
  itr_statement: MessageSquareText,
  itr_tiebreak: Tags,
  mail_classify: Bot,
  mail_extract: MessageSquareText,
};

function usd(n: number | null): string {
  if (n === null) return '—';
  if (n === 0) return '$0';
  return n < 0.01 ? `$${n.toFixed(6)}` : `$${n.toFixed(4)}`;
}

function num(n: number | null): string {
  return n === null ? '—' : n.toLocaleString('en-IN');
}

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof Tags;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="finobix-card p-4">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{label}</span>
      </div>
      <p className="font-num mt-2.5 text-[22px] font-medium text-[var(--color-ink-primary)]">{value}</p>
      {hint ? <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">{hint}</p> : null}
    </div>
  );
}

function StatusPill({ status, code }: { status: ApiAiCall['status']; code: string | null }) {
  return status === 'success' ? (
    <span className="inline-flex items-center gap-1 rounded-[4px] border border-[#42C251]/35 bg-[#42C251]/12 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--color-positive-text)]">
      <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> Success
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--color-danger-text)]">
      <AlertCircle className="h-3 w-3" aria-hidden="true" /> {code === 'BUSY' ? 'Busy, will retry' : code ?? 'Error'}
    </span>
  );
}

/** Pretty JSON block. */
function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre className="max-h-80 overflow-auto rounded-[10px] bg-[#20294C] p-3 text-[12px] leading-relaxed text-[#F0F1F5]">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

type Message = {
  role: string;
  content: string | { type: string; text?: string; image_url?: { url: string } }[];
};

/** Shows the chat messages sent to the model, one block per role. */
function MessagesView({ input }: { input: unknown }) {
  const [showRaw, setShowRaw] = useState(false);
  const obj = (input ?? {}) as { messages?: Message[]; schema?: unknown; temperature?: number };
  const messages = Array.isArray(obj.messages) ? obj.messages : [];
  return (
    <div className="space-y-2">
      {messages.map((m, i) => (
        <div
          key={i}
          className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3"
        >
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            {m.role}
          </p>
          {typeof m.content === 'string' ? (
            <p className="whitespace-pre-wrap break-words text-[13px] text-[var(--color-ink-primary)]">
              {m.content}
            </p>
          ) : (
            m.content.map((part, j) => (
              <p key={j} className="whitespace-pre-wrap break-words text-[13px] text-[var(--color-ink-primary)]">
                {part.type === 'text' ? (
                  part.text
                ) : part.image_url ? (
                  <span className="italic text-[var(--color-ink-secondary)]">{part.image_url.url}</span>
                ) : (
                  JSON.stringify(part)
                )}
              </p>
            ))
          )}
        </div>
      ))}
      {obj.schema !== undefined || obj.temperature !== undefined ? (
        <button
          type="button"
          onClick={() => setShowRaw((v) => !v)}
          className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-ink-primary)] hover:underline"
        >
          {showRaw ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          {showRaw ? 'Hide' : 'Show'} full request (settings and response schema)
        </button>
      ) : null}
      {showRaw ? <JsonBlock value={input} /> : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
        {title}
      </h3>
      {children}
    </section>
  );
}

export function DetailDrawer({
  id,
  onClose,
  onOpenTransaction,
}: {
  id: string | null;
  onClose: () => void;
  onOpenTransaction: (txId: string) => void;
}) {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ['ai-call', id], queryFn: () => api.getAiCall(id!), enabled: !!id });
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id, onClose]);
  if (!id) return null;
  const d: ApiAiCallDetail | undefined = q.data;

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-[#20294C]/35 backdrop-blur-xs"
        onClick={onClose}
      />
      <aside role="dialog" aria-modal="true" aria-label="AI call details" className="relative flex h-dvh w-full max-w-2xl flex-col overflow-hidden border-l border-[var(--color-border-faded)] bg-[var(--color-surface)] shadow-card">
        <header className="flex items-start justify-between gap-3 border-b border-[var(--color-border-faded)] p-5">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
              AI call
            </p>
            <h2 className="mt-0.5 text-lg font-semibold text-[var(--color-ink-primary)]">
              {d ? KIND_LABELS[d.kind] : 'Loading…'}
            </h2>
            {d ? (
              <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">
                {formatIstDateTime(d.createdAt)}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5 text-[var(--color-ink-secondary)] shadow-subtle hover:text-[var(--color-ink-primary)]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="flex-1 space-y-6 overflow-y-auto p-5">
          {q.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-20" />
              <Skeleton className="h-40" />
              <Skeleton className="h-24" />
            </div>
          ) : q.isError ? (
            <ErrorBanner
              message={q.error instanceof Error ? q.error.message : 'Could not load this call.'}
              onRetry={() => void q.refetch()}
            />
          ) : d ? (
            <>
              <Section title="Result">
                <div className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill status={d.status} code={d.errorCode} />
                    <p className="text-sm text-[var(--color-ink-primary)]">{d.outcome.summary}</p>
                  </div>
                  {d.errorMessage ? (
                    <p className="mt-2 text-xs text-[var(--color-danger-text)]">{d.errorMessage}</p>
                  ) : null}
                  {d.outcome.transactionId ? (
                    <button
                      type="button"
                      onClick={() => onOpenTransaction(d.outcome.transactionId!)}
                      className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-ink-primary)] hover:underline"
                    >
                      Open transaction <ExternalLink className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>
              </Section>

              <Section title="Details">
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3.5 text-sm sm:grid-cols-3">
                  {[
                    ...(user?.isAdmin ? [['Model', d.model ?? '—'], ['Provider', d.provider ?? '—']] : []),
                    ['Route', `${d.capability}.${d.tier}`],
                    ['Input tokens', num(d.inputTokens)],
                    ['Output tokens', num(d.outputTokens)],
                    ...(user?.isAdmin ? [['Cost', usd(d.costUsd)]] : []),
                    ['Time taken', `${(d.latencyMs / 1000).toFixed(2)} s`],
                    ['About', `${d.subjectType.replace('_', ' ')}`],
                    ['Request id', d.requestId],
                  ].map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-secondary)]">
                        {k}
                      </dt>
                      <dd className="truncate font-medium text-[var(--color-ink-primary)]" title={v}>
                        {v}
                      </dd>
                    </div>
                  ))}
                </dl>
              </Section>

              {d.kind === 'capture_image' ? (
                <Section title="Image sent">
                  <CaptureImage captureId={d.subjectId} />
                </Section>
              ) : null}

              <Section title="Input sent to the model">
                <MessagesView input={d.input} />
              </Section>

              <Section title="Output from the model">
                {d.output ? (
                  <div className="space-y-2">
                    {d.output.decision !== null && d.output.decision !== undefined ? (
                      <>
                        <p className="text-[11px] font-semibold text-[var(--color-ink-secondary)]">
                          Parsed answer
                        </p>
                        <JsonBlock value={d.output.decision} />
                      </>
                    ) : null}
                    <p className="text-[11px] font-semibold text-[var(--color-ink-secondary)]">
                      Raw text{d.output.finishReason ? ` · finish: ${d.output.finishReason}` : ''}
                    </p>
                    <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3 text-[12px] text-[var(--color-ink-primary)]">
                      {d.output.text ?? '(empty)'}
                    </pre>
                  </div>
                ) : (
                  <p className="text-sm text-[var(--color-ink-secondary)]">
                    No output: the call failed before the model answered.
                  </p>
                )}
              </Section>
            </>
          ) : null}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

export function AiActivityPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<'activity' | 'settings'>('activity');
  return (
    <div className="finobix-page-in space-y-6">
      <PageHeader
        eyebrow="Transparency"
        title="AI activity"
        subtitle={
          tab === 'activity'
            ? `Every AI call made for your account: what was sent, what came back, how long it took, ${user?.isAdmin ? 'what it cost, ' : ''}and what Finobix did with the answer.`
            : 'System prompts and categories used by every AI call. Model choice, budgets and limits are set in the Brainer console.'
        }
      />
      {user?.isAdmin ? <FreeModelsSwitch /> : null}
      {user?.isAdmin ? (
        <div role="tablist" className="inline-flex gap-1.5 rounded-[10px] bg-[var(--color-surface-pill)] p-1.5">
          {(
            [
              ['activity', 'Activity'],
              ['settings', 'AI settings'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              type="button"
              onClick={() => setTab(key)}
              className={`h-[34px] rounded-[6px] px-4 text-xs font-semibold uppercase tracking-[0.04em] transition ${
                tab === key
                  ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                  : 'bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {tab === 'settings' && user?.isAdmin ? <AiSettingsPanel /> : <AiActivityLog />}
    </div>
  );
}

function AiActivityLog() {
  const { user } = useAuth();
  const month = getCurrentMonthRange();
  const [kind, setKind] = useState<AiCallKind | ''>('');
  const [status, setStatus] = useState<'' | 'success' | 'error'>('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [openTx, setOpenTx] = useState<ApiTransaction | null>(null);

  const summary = useQuery({
    queryKey: ['ai-summary', month.from],
    queryFn: () => api.getAiSummary({ from: month.from, to: month.to }),
  });
  const calls = useInfiniteQuery({
    queryKey: ['ai-calls', kind, status],
    queryFn: ({ pageParam }) =>
      api.getAiCalls({
        limit: 50,
        cursor: pageParam,
        kind: kind || undefined,
        status: status || undefined,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) =>
      last.pagination.hasMore ? (last.pagination.nextCursor ?? undefined) : undefined,
    refetchInterval: 15_000,
  });
  const items = calls.data?.pages.flatMap((p) => p.items) ?? [];
  const s = summary.data;

  const openTransaction = async (txId: string) => {
    try {
      setOpenTx(await api.getTransaction(txId));
    } catch {
      // The transaction may have been deleted; the outcome text already says so.
    }
  };

  return (
    <div className="space-y-6">
      {s?.creditsExhausted ? <ErrorBanner title="You have 0 credits" message="Contact the developer to add more credits." /> : null}
      {summary.isLoading ? (
        <SkeletonTiles count={4} className="grid grid-cols-2 gap-3 lg:grid-cols-4" />
      ) : summary.isError ? (
        <ErrorBanner
          title="Could not load this month's totals"
          message={summary.error.message}
          onRetry={() => void summary.refetch()}
        />
      ) : (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              icon={Bot}
              label={`AI calls · ${month.label}`}
              value={num(s?.calls ?? 0)}
              hint={s && s.errors ? `${s.errors} failed` : 'No failures'}
            />
            <StatCard
              icon={Cpu}
              label="Tokens in / out"
              value={`${num(s?.inputTokens ?? 0)} / ${num(s?.outputTokens ?? 0)}`}
            />
            <StatCard
              icon={Coins}
              label={user?.isAdmin ? 'Cost this month' : 'AI usage charge this month'}
              value={usd(s?.costUsd ?? 0)}
              hint={user?.isAdmin ? 'As reported by the provider' : 'Charge for AI processing of your data'}
            />
            <StatCard
              icon={Clock}
              label="Most used"
              value={
                s && s.byKind.length
                  ? KIND_LABELS[[...s.byKind].sort((a, b) => b.calls - a.calls)[0]!.kind]
                  : '—'
              }
            />
      </div>
      )}

      {s && s.byKind.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {s.byKind.map((k) => (
            <span
              key={k.kind}
              className="rounded-[6px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] px-3 py-1 text-xs text-[var(--color-ink-secondary)] shadow-subtle"
            >
              {KIND_LABELS[k.kind]}:{' '}
              <strong className="font-num font-semibold text-[var(--color-ink-primary)]">{k.calls}</strong> ·{' '}
              {user?.isAdmin ? `${usd(k.costUsd)} · ` : ''}avg {(k.avgLatencyMs / 1000).toFixed(1)} s
            </span>
          ))}
        </div>
      ) : summary.isLoading ? <Skeleton className="h-7 w-52" /> : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex w-full gap-3 sm:w-auto">
          <label className="min-w-0 flex-1 sm:w-56 sm:flex-none">
            <span className="sr-only">Type</span>
            <select
              className={`${FINOBIX_SELECT_CLASS} h-[38px] text-xs`}
              value={kind}
              onChange={(e) => setKind(e.target.value as AiCallKind | '')}
            >
              <option value="">All types</option>
              {(Object.keys(KIND_LABELS) as AiCallKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-0 flex-1 sm:w-44 sm:flex-none">
            <span className="sr-only">Status</span>
            <select
              className={`${FINOBIX_SELECT_CLASS} h-[38px] text-xs`}
              value={status}
              onChange={(e) => setStatus(e.target.value as '' | 'success' | 'error')}
            >
              <option value="">Any status</option>
              <option value="success">Success</option>
              <option value="error">Failed</option>
            </select>
          </label>
        </div>
        <a href="#emails" className={FINOBIX_SECONDARY_BTN_CLASS}>
          Captured emails ↓
        </a>
      </div>

      {calls.isError ? (
        <ErrorBanner
          message={calls.error instanceof Error ? calls.error.message : 'Something went wrong. Please try again.'}
          title="Could not load AI calls"
          onRetry={() => void calls.refetch()}
        />
      ) : calls.isLoading ? (
        <SkeletonRows rows={8} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Bot className="h-5 w-5" />}
          title="No AI calls yet"
          description="AI is used only when the rules can't read a message, to pick a category for a spend, or when you add a receipt or pasted text. Calls will appear here."
        />
      ) : (
        <div className="finobix-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                <tr>
                  <th className="px-4 py-3">When</th>
                  <th className="px-4 py-3">Type</th>
                  {user?.isAdmin ? <th className="hidden px-4 py-3 md:table-cell">Model</th> : null}
                  <th className="px-4 py-3">Status</th>
                  <th className="hidden px-4 py-3 text-right sm:table-cell">Tokens</th>
                  {user?.isAdmin ? <th className="hidden px-4 py-3 text-right lg:table-cell">Cost</th> : null}
                  <th className="hidden px-4 py-3 text-right lg:table-cell">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border-faded)]">
                {items.map((c) => {
                  const Icon = KIND_ICONS[c.kind] ?? Bot;
                  return (
                    <tr
                      key={c.id}
                      onClick={() => setOpenId(c.id)}
                      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setOpenId(c.id)}
                      tabIndex={0}
                      className="cursor-pointer transition hover:bg-[var(--color-surface-subtle)] focus-visible:bg-[var(--color-surface-subtle)] focus-visible:-outline-offset-2"
                    >
                      <td
                        className="whitespace-nowrap px-4 py-3 text-xs text-[var(--color-ink-secondary)]"
                        title={formatIstDateTime(c.createdAt)}
                      >
                        {formatRelativeTime(c.createdAt)}
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center gap-2 font-medium text-[var(--color-ink-primary)]">
                          <Icon className="h-4 w-4 text-[var(--color-ink-secondary)]" aria-hidden="true" />
                          {KIND_LABELS[c.kind]}
                        </span>
                      </td>
                      {user?.isAdmin ? (
                        <td className="hidden px-4 py-3 text-xs text-[var(--color-ink-secondary)] md:table-cell">
                          {c.model ?? '—'}
                        </td>
                      ) : null}
                      <td className="px-4 py-3">
                        <StatusPill status={c.status} code={c.errorCode} />
                      </td>
                      <td className="font-num hidden px-4 py-3 text-right text-xs text-[var(--color-ink-secondary)] sm:table-cell">
                        {c.inputTokens === null ? '—' : `${num(c.inputTokens)} → ${num(c.outputTokens)}`}
                      </td>
                      {user?.isAdmin ? (
                        <td className="font-num hidden px-4 py-3 text-right text-xs text-[var(--color-ink-secondary)] lg:table-cell">
                          {usd(c.costUsd)}
                        </td>
                      ) : null}
                      <td className="font-num hidden px-4 py-3 text-right text-xs text-[var(--color-ink-secondary)] lg:table-cell">
                        {(c.latencyMs / 1000).toFixed(1)} s
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {calls.hasNextPage ? (
            <div className="border-t border-[var(--color-border-faded)] p-3 text-center">
              <button
                type="button"
                onClick={() => void calls.fetchNextPage()}
                disabled={calls.isFetchingNextPage}
                className={FINOBIX_SECONDARY_BTN_CLASS}
              >
                {calls.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </button>
            </div>
          ) : null}
        </div>
      )}

      <EmailsSection
        onOpenAiCall={(aiCallId) => setOpenId(aiCallId)}
        onOpenTransaction={(txId) => void openTransaction(txId)}
        hasModalOpen={Boolean(openTx || openId)}
      />

      <DetailDrawer
        id={openId}
        onClose={() => setOpenId(null)}
        onOpenTransaction={(txId) => void openTransaction(txId)}
      />
      <TransactionDrawer transaction={openTx} onClose={() => setOpenTx(null)} onUpdated={setOpenTx} />
    </div>
  );
}
