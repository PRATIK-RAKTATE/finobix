import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bot, Check, Download, ExternalLink, FileText, Loader2, Mail, RefreshCw, Search, Undo2, X } from 'lucide-react';
import type { StatementBillSearchHit, StatementRow, StatementRowBill } from '@finobix/contracts';
import { FINOBIX_INPUT_CLASS, FINOBIX_SECONDARY_BTN_CLASS } from '../ui';
import { useToast } from '../Toast';
import { useMailboxes } from '../../lib/accounts';
import { formatPaise } from '../../lib/money';
import { statementsApi } from '../../lib/statements';
import { StoredMail } from '../mail/SourceMail';
import { formatDay } from './StatementStatus';

const BAND: Record<StatementRowBill['band'], string> = {
  high: 'border-[#42C251]/35 bg-[#42C251]/12 text-[var(--color-positive-text)]',
  medium: 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
  low: 'border-[var(--color-border)] bg-[var(--color-surface-muted)] text-[var(--color-ink-secondary)]',
};
const PROOF: Record<StatementRowBill['proof'], string> = {
  invoice_pdf: 'Invoice PDF', receipt_mail: 'Receipt mail', payment_alert: 'Payment alert', link_only: 'Invoice link', mail: 'Mail',
};
const btn = `${FINOBIX_SECONDARY_BTN_CLASS} !px-2 !py-1 text-xs`;

const NO_EMAIL_LABELS = {
  before_history: 'This charge is from before your email history starts',
  no_mailbox: 'No Gmail is connected',
  still_downloading: 'Your email is still being downloaded',
} as const;

/** The Bill cell of a debit row: download / link / "n possible" / "—". Without automatic matching: the user's bill, or "Find mail". */
export function BillCell({ row, auto, onOpen }: { row: StatementRow; auto: boolean; onOpen: () => void }) {
  const { toast } = useToast();
  const b = row.bill;
  if (!b) return null;
  const best = b.best;
  const found = b.state === 'found' && best;
  return (
    <div className="flex items-center justify-end gap-1">
      {found && best.attachmentId ? (
        <button
          type="button" className={btn} title={best.attachmentName ?? 'Download the bill'} aria-label={`Download the bill for row ${row.index + 1}`}
          onClick={() => void statementsApi.downloadBill(best).catch((e: Error) => toast({ title: 'Download failed', description: e.message, variant: 'error' }))}
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : found && best.link ? (
        <a className={btn} href={best.link} target="_blank" rel="noreferrer noopener" aria-label="Open the invoice link"><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /></a>
      ) : null}
      <button type="button" onClick={onOpen} className={`${btn} whitespace-nowrap`} aria-label={`Bills for row ${row.index + 1}`}>
        {found ? <><FileText className="h-3.5 w-3.5" aria-hidden="true" /> Bill</>
          : !auto ? <><Search className="h-3.5 w-3.5" aria-hidden="true" /> Find mail</>
          : b.state === 'possible' ? `${b.candidates} possible`
            : b.state === 'none' ? <><Search className="h-3.5 w-3.5" aria-hidden="true" /> Find</>
              : b.state === 'no_email' ? <span title={b.noEmailReason ? NO_EMAIL_LABELS[b.noEmailReason] : undefined}>No email</span>
                : <><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Checking</>}
      </button>
    </div>
  );
}

/** Side panel: every candidate with its score and reasons, the AI's verdict, and search/recheck for this charge. */
export function RowBillsPanel({ statementId, row, auto, onClose }: { statementId: string; row: StatementRow; auto: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const key = ['statement-row-bills', statementId, row.index] as const;
  const bills = useQuery({ queryKey: key, queryFn: () => statementsApi.bills(statementId, row.index) });
  const [busy, setBusy] = useState<string | null>(null);
  const shift = (d: number) => new Date(Date.parse(`${row.date}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
  const [q, setQ] = useState('');
  const [from, setFrom] = useState(shift(-35));
  const [to, setTo] = useState(shift(10));
  const [anyAmount, setAnyAmount] = useState(false);
  const [hits, setHits] = useState<StatementBillSearchHit[] | null>(null);
  /** The mail being read. The lists stay mounted but hidden, so Back returns to the same place. */
  const [reading, setReading] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const cameFrom = useRef<{ button: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    if (reading) {
      scroller.current?.scrollTo(0, 0);
      backButton.current?.focus();
    } else if (cameFrom.current) {
      scroller.current?.scrollTo(0, cameFrom.current.top);
      // The result itself is gone when the user said "Not this".
      if (cameFrom.current.button.isConnected) cameFrom.current.button.focus({ preventScroll: true });
      else scroller.current?.focus({ preventScroll: true });
      cameFrom.current = null;
    }
  }, [reading]);
  const open = (mailId: string, button: HTMLElement) => {
    cameFrom.current = { button, top: scroller.current?.scrollTop ?? 0 };
    setReading(mailId);
  };
  const [together, setTogether] = useState<string[]>([]);
  const splitKey = ['statement-split-suggestions', statementId] as const;
  const splits = useQuery({ queryKey: splitKey, queryFn: () => statementsApi.splitSuggestions(statementId), enabled: auto });
  const mailboxes = useMailboxes();
  const toggle = (mailId: string) => setTogether((ids) => (ids.includes(mailId) ? ids.filter((x) => x !== mailId) : [...ids, mailId]));

  /** Saves a group, then reads this charge's bills again. */
  const saveGroup = (save: () => Promise<void>) => act('group', async () => {
    await save();
    setTogether([]);
    await queryClient.invalidateQueries({ queryKey: splitKey });
    return statementsApi.bills(statementId, row.index);
  }, 'Saved as the bill.');

  async function act(name: string, run: () => Promise<StatementRowBill[]>, done?: string) {
    setBusy(name);
    try {
      queryClient.setQueryData(key, await run());
      await queryClient.invalidateQueries({ queryKey: ['statement-rows'] });
      if (done) toast({ title: done, variant: 'success' });
    } catch (error) {
      toast({ title: 'Something went wrong', description: error instanceof Error ? error.message : undefined, variant: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function search(ev: FormEvent) {
    ev.preventDefault();
    setBusy('search');
    try {
      setHits(await statementsApi.searchRow(statementId, row.index, { q: q.trim() || undefined, from, to, amountPaise: anyAmount ? undefined : row.amountPaise }));
    } catch (error) {
      toast({ title: 'Search failed', description: error instanceof Error ? error.message : undefined, variant: 'error' });
    } finally {
      setBusy(null);
    }
  }

  const list = bills.data ?? [];
  const known = new Set(list.map((b) => b.mailId));
  const decide = (b: StatementRowBill, d: 'confirm' | 'reject' | 'undo') => act(b.id, () => statementsApi.decideBill(statementId, row.index, b.id, d), d === 'confirm' ? 'Saved as the bill.' : undefined);
  const pick = (h: StatementBillSearchHit) => act(`pick-${h.mailId}`, () => statementsApi.pickBill(statementId, row.index, h.mailId, h.attachmentId), 'Saved as the bill.');
  const readBill = list.find((b) => b.mailId === reading);
  const readHit = hits?.find((h) => h.mailId === reading);
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/40" role="dialog" aria-modal="true" aria-labelledby="row-bills-title" onClick={onClose}>
      <div ref={scroller} tabIndex={-1} className="h-full w-full max-w-xl overflow-y-auto outline-none bg-[var(--color-surface)] p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="row-bills-title" className="text-lg font-semibold">Bill for this charge</h2>
            <p className="mt-1 text-sm">{formatDay(row.date)} · <span className="font-semibold tabular-nums">{formatPaise(row.amountPaise)}</span></p>
            <p className="mt-0.5 break-words text-xs text-[var(--color-ink-secondary)]">{row.narration}</p>
            {row.bill?.funnel ? (
              <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
                Checked {row.bill.funnel.inWindow} mails in the date window · {row.bill.funnel.amountOrRef} with this amount or reference · {row.bill.funnel.kept} kept
              </p>
            ) : null}
            {row.bill?.aiError ? <p className="mt-1 text-xs text-[var(--color-warning-text)]">AI check pending: {row.bill.aiError}</p> : null}
          </div>
          <button type="button" className={btn} onClick={onClose} aria-label="Close"><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>

        {reading ? (
          <section className="mt-4 space-y-4" aria-label="Email">
            <div className="flex flex-wrap items-center gap-2">
              <button ref={backButton} type="button" className={btn} onClick={() => setReading(null)}><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Back</button>
              {readBill?.status === 'confirmed' ? <span className="text-xs font-semibold text-[var(--color-positive-text)]">✓ This is the bill</span> : (
                <button type="button" className={btn} disabled={busy !== null} onClick={() => void (readBill ? decide(readBill, 'confirm') : readHit && pick(readHit))}>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" /> This is the bill
                </button>
              )}
              {readBill?.status === 'rejected' ? <span className="text-xs font-semibold">Not this</span> : (
                <button
                  type="button" className={btn} disabled={busy !== null}
                  onClick={() => {
                    if (readBill) { void decide(readBill, 'reject'); return; }
                    // Only a search result: nothing is saved yet, so it just leaves the list.
                    setHits((all) => all?.filter((h) => h.mailId !== reading) ?? null);
                    setTogether((ids) => ids.filter((id) => id !== reading));
                    setReading(null);
                  }}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" /> Not this
                </button>
              )}
            </div>
            <StoredMail key={reading} id={reading} />
          </section>
        ) : null}

        <div hidden={reading !== null}>
          {auto ? (
            <div className="mt-3">
              <button type="button" className={btn} disabled={busy !== null} onClick={() => void act('recheck', () => statementsApi.recheckRow(statementId, row.index), 'Checked the mail again.')}>
                <RefreshCw className={`h-3.5 w-3.5 ${busy === 'recheck' ? 'animate-spin' : ''}`} aria-hidden="true" /> Recheck now (rules + AI)
              </button>
            </div>
  
          ) : null}

          <h3 className="mt-5 text-sm font-semibold">{auto ? 'Candidates' : 'Your choices'}</h3>
          {bills.isPending ? <p className="mt-2 text-sm text-[var(--color-ink-secondary)]">Loading…</p>
            : !list.length ? <p className="mt-2 text-sm text-[var(--color-ink-secondary)]">{auto ? 'No mail matched this charge automatically. Search below.' : 'No bill saved for this charge yet. Search your mail below.'}</p>
              : (
                <ul className="mt-2 space-y-3">
                  {list.map((b) => <Candidate key={b.id} bill={b} busy={busy !== null} onOpen={(button) => open(b.mailId, button)} onDecide={(d) => void decide(b, d)} />)}
                </ul>
              )}

          {(splits.data ?? []).filter((x) => x.rowIndexes.includes(row.index)).map((x) => (
            <div key={x.mailId} className="finobix-card mt-3 p-3 text-sm">
              <p className="break-words font-semibold">{x.subject || '(no subject)'}</p>
              <p className="mt-1 text-xs">One bill of {formatPaise(x.totalPaise)} that rows {x.rowIndexes.map((i) => i + 1).join(' + ')} add up to. Were they all for this bill?</p>
              <button type="button" className={`${btn} mt-2`} disabled={busy !== null} onClick={() => void saveGroup(() => statementsApi.confirmSplit(statementId, x.rowIndexes, x.mailId))}>
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Yes, link all {x.rowIndexes.length} charges
              </button>
            </div>
          ))}

          <form onSubmit={(ev) => void search(ev)} className="mt-6 space-y-2" aria-label="Search mail for this charge">
            <h3 className="text-sm font-semibold">Search mail</h3>
            {mailboxes.data?.length === 0 ? (
              <p className="text-sm text-[var(--color-warning-text)]">No Gmail is connected, so there may be no mail to search. <Link to="/settings#gmail" className="font-semibold underline">Connect Gmail in Settings</Link></p>
            ) : null}
            <input className={FINOBIX_INPUT_CLASS} value={q} onChange={(e) => setQ(e.currentTarget.value)} placeholder="Words: merchant, order number, invoice…" aria-label="Words to search for" />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-1">From <input type="date" className={FINOBIX_INPUT_CLASS} value={from} onChange={(e) => setFrom(e.currentTarget.value)} /></label>
              <label className="flex items-center gap-1">To <input type="date" className={FINOBIX_INPUT_CLASS} value={to} onChange={(e) => setTo(e.currentTarget.value)} /></label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={anyAmount} onChange={(e) => setAnyAmount(e.currentTarget.checked)} /> Any amount</label>
            </div>
            <button type="submit" className={btn} disabled={busy !== null || (anyAmount && q.trim().length < 2)}>
              <Search className="h-3.5 w-3.5" aria-hidden="true" /> Search
            </button>
            {anyAmount && q.trim().length < 2 ? <p className="text-xs text-[var(--color-ink-secondary)]">With any amount, type at least two letters to search for.</p> : null}
          </form>
          {hits ? (
            hits.length ? (
              <ul className="mt-3 space-y-3">
                {hits.map((h) => (
                  <li key={h.mailId} className="finobix-card p-3 text-sm">
                    <MailLine bill={h} />
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <OpenMail onOpen={(button) => open(h.mailId, button)} />
                      {known.has(h.mailId) ? <span className="text-xs text-[var(--color-ink-secondary)]">Already a candidate</span> : (
                        <button type="button" className={btn} disabled={busy !== null} onClick={() => void pick(h)}>
                          <Check className="h-3.5 w-3.5" aria-hidden="true" /> This is the bill
                        </button>
                      )}
                      <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={together.includes(h.mailId)} onChange={() => toggle(h.mailId)} /> One of several bills</label>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-2 text-sm text-[var(--color-ink-secondary)]">Nothing found.{' '}
              {anyAmount ? 'Widen the dates or change the words.' : `Only mail with this charge's amount (${formatPaise(row.amountPaise)}) was searched. To find another amount, tick "Any amount"; or widen the dates or change the words.`}
            </p>
          ) : null}
          {together.length > 1 ? (
            <button type="button" className={`${btn} mt-3`} disabled={busy !== null} onClick={() => void saveGroup(() => statementsApi.confirmCombined(statementId, row.index, together))}>
              <Check className="h-3.5 w-3.5" aria-hidden="true" /> These {together.length} bills together are for this charge
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function OpenMail({ onOpen }: { onOpen: (button: HTMLElement) => void }) {
  return <button type="button" className={btn} onClick={(e) => onOpen(e.currentTarget)}><Mail className="h-3.5 w-3.5" aria-hidden="true" /> Open mail</button>;
}

function MailLine({ bill }: { bill: Omit<StatementBillSearchHit, 'foundInPdf'> & { foundInPdf?: boolean } }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-[4px] border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${BAND[bill.band]}`}>{bill.band} · {bill.score}</span>
        <span className="text-xs text-[var(--color-ink-secondary)]">{PROOF[bill.proof]}</span>
        {bill.foundInPdf ? <span className="text-xs font-semibold">Found in PDF</span> : null}
      </div>
      <p className="mt-1 break-words font-semibold">{bill.mail.subject || '(no subject)'}</p>
      <p className="text-xs text-[var(--color-ink-secondary)]">{bill.mail.from} · {formatDay(bill.mail.date.slice(0, 10))}</p>
      {bill.reasons.length ? <p className="mt-1 text-xs">{bill.reasons.join(' · ')}</p> : null}
    </>
  );
}

function Candidate({ bill, busy, onOpen, onDecide }: { bill: StatementRowBill; busy: boolean; onOpen: (button: HTMLElement) => void; onDecide: (d: 'confirm' | 'reject' | 'undo') => void }) {
  const { toast } = useToast();
  const faded = bill.status === 'rejected' || bill.ai?.verdict === 'different';
  return (
    <li className={`finobix-card p-3 text-sm ${faded ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        {bill.status === 'confirmed' ? <span className="text-xs font-semibold text-[var(--color-positive-text)]">✓ Bill · {bill.decidedBy === 'user' ? 'chosen by you' : bill.decidedBy === 'ai' ? 'checked by AI' : 'same reference'}</span> : null}
        {bill.group ? <span className="text-xs text-[var(--color-ink-secondary)]">{bill.group === 'split' ? 'One bill for several charges' : 'One of several bills for this charge'}</span> : null}
        {bill.status === 'rejected' ? <span className="text-xs font-semibold">Not this · {bill.decidedBy === 'user' ? 'you' : 'auto'}</span> : null}
      </div>
      <MailLine bill={bill} />
      {bill.ai ? (
        <p className="mt-1 flex gap-1 text-xs">
          <Bot className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            AI: {bill.ai.verdict === 'same_payment' ? 'same payment' : bill.ai.verdict === 'related' ? 'related, not proof' : 'different payment'} ({bill.ai.proofKind}) — {bill.ai.reason}
            {bill.ai.invoiceNo ? ` · Invoice ${bill.ai.invoiceNo}` : ''}{bill.ai.gstin ? ` · GSTIN ${bill.ai.gstin}` : ''}{bill.ai.itrSection ? ` · ITR ${bill.ai.itrSection}` : ''}
            {bill.ai.checks.length ? <span className="text-[var(--color-warning-text)]"> · Not confirmed: {bill.ai.checks.join('; ')}</span> : null}
          </span>
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <OpenMail onOpen={onOpen} />
        {bill.attachmentId ? (
          <button type="button" className={btn} onClick={() => void statementsApi.downloadBill(bill).catch((e: Error) => toast({ title: 'Download failed', description: e.message, variant: 'error' }))}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> {bill.attachmentName ?? 'Download'}
          </button>
        ) : null}
        {bill.link ? <a className={btn} href={bill.link} target="_blank" rel="noreferrer noopener"><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> Open invoice link</a> : null}
        {bill.status !== 'confirmed' ? <button type="button" className={btn} disabled={busy} onClick={() => onDecide('confirm')}><Check className="h-3.5 w-3.5" aria-hidden="true" /> This is the bill</button> : null}
        {bill.status !== 'rejected' ? <button type="button" className={btn} disabled={busy} onClick={() => onDecide('reject')}><X className="h-3.5 w-3.5" aria-hidden="true" /> Not this</button> : null}
        {bill.decidedBy === 'user' ? <button type="button" className={btn} disabled={busy} onClick={() => onDecide('undo')}><Undo2 className="h-3.5 w-3.5" aria-hidden="true" /> Undo</button> : null}
      </div>
    </li>
  );
}
