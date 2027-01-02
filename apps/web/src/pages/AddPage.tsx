import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  ImagePlus,
  Loader2,
  PenLine,
  Upload,
  XCircle,
} from 'lucide-react';
import { INSTITUTIONS } from '@finobix/constants';
import type { AccountKind, PaymentChannel, TransactionDirection } from '@finobix/contracts';
import { useToast } from '../components/Toast';
import {
  EmptyState,
  ErrorBanner,
  FINOBIX_INPUT_CLASS,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SELECT_CLASS,
  FINOBIX_TEXTAREA_CLASS,
  PageHeader,
  Skeleton,
} from '../components/ui';
import { api, ApiClientError, type ApiCapture } from '../lib/api';
import { useCategoryList, CHANNEL_LABELS } from '../lib/categories';
import { formatIstDateTime, getIstParts, istInputsToIso } from '../lib/date';
import { parseRupeesToPaise } from '../lib/money';
import { invalidateFinanceQueries, queryKeys } from '../lib/queries';

type AddTab = 'manual' | 'receipt' | 'text';

const ACCEPTED_IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|heic|heif)$/i;
const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

function CapturePoller({ captureId }: { captureId: string }) {
  const queryClient = useQueryClient();

  const captureQuery = useQuery({
    queryKey: queryKeys.capture(captureId),
    queryFn: () => api.getCapture(captureId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return !status || status === 'pending' || status === 'processing' ? 2000 : false;
    },
  });

  const capture = captureQuery.data;

  useEffect(() => {
    if (capture?.status === 'done') {
      void invalidateFinanceQueries(queryClient);
      void queryClient.invalidateQueries({ queryKey: queryKeys.captures });
    } else if (capture?.status === 'failed' || capture?.status === 'no_transaction') {
      void queryClient.invalidateQueries({ queryKey: queryKeys.captures });
    }
  }, [capture?.status, queryClient]);

  if (captureQuery.isError) {
    return (
      <ErrorBanner
        title="Could not check capture status"
        message={captureQuery.error instanceof ApiClientError ? captureQuery.error.detail : 'Polling failed.'}
        onRetry={() => void captureQuery.refetch()}
      />
    );
  }

  if (!capture || capture.status === 'pending' || capture.status === 'processing') {
    return (
      <div className="flex items-center gap-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-[var(--color-ink-primary)] shadow-subtle">
        <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[var(--color-ink-secondary)]" aria-hidden="true" />
        <div>
          <p className="text-sm font-semibold">
            {capture?.status === 'processing' ? 'Extracting transaction details…' : 'Queued for AI extraction…'}
          </p>
          <p className="text-xs text-[var(--color-ink-secondary)]">Checking every 2 seconds automatically.</p>
        </div>
      </div>
    );
  }

  if (capture.status === 'done') {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[#42C251]/45 bg-[#42C251]/10 p-4 text-[var(--color-ink-primary)]">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#42C251]" aria-hidden="true" />
          <div>
            <p className="text-sm font-semibold">Transaction extracted!</p>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              It is in your transactions. Open it there to correct or delete it.
            </p>
          </div>
        </div>
        <Link to="/transactions" className={FINOBIX_PRIMARY_BTN_CLASS}>
          See transactions
        </Link>
      </div>
    );
  }

  if (capture.status === 'no_transaction') {
    return (
      <div className="flex items-start gap-3 rounded-[12px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-4 text-[var(--color-warning-text)]">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div>
          <p className="text-sm font-semibold">
            {capture.error ? 'Transaction not saved' : 'No financial transaction detected'}
          </p>
          <p className="text-xs opacity-90">
            {capture.error ||
              'The AI did not find an amount or payment record in this submission. You can enter it manually instead.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-3 rounded-[12px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-4 text-[var(--color-danger-text)]">
      <XCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div>
        <p className="text-sm font-semibold">Extraction failed</p>
        <p className="text-xs opacity-90">
          {capture.error || 'AI extraction could not process this capture. You can enter the transaction manually.'}
        </p>
      </div>
    </div>
  );
}

function CaptureStatusPill({ status }: { status: ApiCapture['status'] }) {
  const styles: Record<ApiCapture['status'], string> = {
    pending: 'bg-[var(--color-surface-subtle)] text-[var(--color-ink-secondary)]',
    processing: 'bg-[var(--color-surface-pill)] text-[var(--color-ink-primary)]',
    done: 'bg-[#42C251]/15 text-[var(--color-positive-text)]',
    no_transaction: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]',
    failed: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]',
  };
  const labels: Record<ApiCapture['status'], string> = {
    pending: 'Pending',
    processing: 'Processing',
    done: 'Extracted',
    no_transaction: 'No transaction',
    failed: 'Failed',
  };
  return (
    <span
      className={`rounded-[4px] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] ${styles[status]}`}
    >
      {labels[status]}
    </span>
  );
}

export function AddPage() {
  const categories = useCategoryList();
  const [tab, setTab] = useState<AddTab>('manual');
  const queryClient = useQueryClient();
  const { toast } = useToast();

  // ── Manual Entry State ──
  const nowIst = getIstParts();
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [direction, setDirection] = useState<TransactionDirection>('debit');
  const [amountInput, setAmountInput] = useState('');
  const [dateInput, setDateInput] = useState(nowIst.ymd);
  const [timeInput, setTimeInput] = useState(nowIst.hm);
  const [categoryId, setCategoryId] = useState('food');
  const [counterparty, setCounterparty] = useState('');
  const [channel, setChannel] = useState<PaymentChannel>('upi');
  const [institution, setInstitution] = useState('');
  const [accountKind, setAccountKind] = useState<AccountKind>('unknown');
  const [accountLast4, setAccountLast4] = useState('');
  const [note, setNote] = useState('');
  const [manualFieldErrors, setManualFieldErrors] = useState<Record<string, string>>({});
  const [manualFormError, setManualFormError] = useState<string | null>(null);
  const [lastCreatedId, setLastCreatedId] = useState<string | null>(null);

  // ── Receipt Upload State ──
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [filePreviewUrl, setFilePreviewUrl] = useState<string | null>(null);
  const [receiptNote, setReceiptNote] = useState('');
  const [receiptKey, setReceiptKey] = useState(() => crypto.randomUUID());
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [activeReceiptCaptureId, setActiveReceiptCaptureId] = useState<string | null>(null);

  // ── Text Capture State ──
  const [rawText, setRawText] = useState('');
  const [textNote, setTextNote] = useState('');
  const [textKey, setTextKey] = useState(() => crypto.randomUUID());
  const [textFieldErrors, setTextFieldErrors] = useState<Record<string, string>>({});
  const [textError, setTextError] = useState<string | null>(null);
  const [activeTextCaptureId, setActiveTextCaptureId] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    };
  }, [filePreviewUrl]);

  const capturesListQuery = useQuery({
    queryKey: queryKeys.captures,
    queryFn: () => api.getCaptures(),
    enabled: tab === 'receipt' || tab === 'text',
  });

  const manualMutation = useMutation({
    mutationFn: (payload: Parameters<typeof api.createTransaction>[0]) =>
      api.createTransaction(payload, idempotencyKey),
    onSuccess: async (created) => {
      await invalidateFinanceQueries(queryClient);
      setLastCreatedId(created.id);
      setIdempotencyKey(crypto.randomUUID());
      setAmountInput('');
      setCounterparty('');
      setNote('');
      setAccountLast4('');
      setManualFieldErrors({});
      setManualFormError(null);
      toast({ title: 'Transaction added', variant: 'success' });
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        setManualFieldErrors(err.fieldErrors);
        setManualFormError(err.detail);
      } else {
        setManualFormError('Failed to save transaction.');
      }
    },
  });

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setManualFieldErrors({});
    setManualFormError(null);
    setLastCreatedId(null);

    const parsedAmount = parseRupeesToPaise(amountInput);
    const errors: Record<string, string> = {};
    if (!parsedAmount.ok) errors.amountPaise = parsedAmount.error;
    if (!dateInput) errors.occurredAt = 'Pick a date.';
    if (accountLast4 && !/^\d{4}$/.test(accountLast4)) {
      errors.accountLast4 = 'Enter exactly 4 digits.';
    }
    if (Object.keys(errors).length > 0) {
      setManualFieldErrors(errors);
      return;
    }

    if (!parsedAmount.ok) return;

    manualMutation.mutate({
      direction,
      amountPaise: parsedAmount.paise,
      occurredAt: istInputsToIso(dateInput, timeInput),
      categoryId,
      counterparty: counterparty.trim() || null,
      note: note.trim() || null,
      channel,
      accountKind,
      accountLast4: accountLast4 || null,
      institution: institution || null,
    });
  };

  const selectFile = (file: File | null) => {
    setReceiptError(null);
    if (!file) return;
    if (file.size > MAX_IMAGE_SIZE) {
      setReceiptError('Image must be 10 MB or smaller.');
      return;
    }
    const validType =
      ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'].includes(file.type) ||
      ACCEPTED_IMAGE_EXTENSIONS.test(file.name);
    if (!validType) {
      setReceiptError('Unsupported format. Use JPEG, PNG, WebP, or HEIC.');
      return;
    }
    if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    setSelectedFile(file);
    setFilePreviewUrl(URL.createObjectURL(file));
    setReceiptKey(crypto.randomUUID());
    setActiveReceiptCaptureId(null);
  };

  const uploadMutation = useMutation({
    mutationFn: () =>
      api.uploadImageCapture(selectedFile!, receiptNote, receiptKey, (pct) => setUploadProgress(pct)),
    onSuccess: (capture) => {
      setUploadProgress(null);
      setActiveReceiptCaptureId(capture.id);
      setReceiptKey(crypto.randomUUID());
      setSelectedFile(null);
      if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
      setFilePreviewUrl(null);
      setReceiptNote('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.captures });
      toast({ title: 'Receipt uploaded', description: 'AI extraction started.', variant: 'info' });
    },
    onError: (err) => {
      setUploadProgress(null);
      setReceiptError(err instanceof ApiClientError ? err.detail : 'Upload failed.');
    },
  });

  const textMutation = useMutation({
    mutationFn: () => api.createTextCapture({ text: rawText, note: textNote }, textKey),
    onSuccess: (capture) => {
      setActiveTextCaptureId(capture.id);
      setTextKey(crypto.randomUUID());
      setRawText('');
      setTextNote('');
      setTextFieldErrors({});
      setTextError(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.captures });
      toast({ title: 'Text submitted', description: 'AI extraction started.', variant: 'info' });
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        setTextFieldErrors(err.fieldErrors);
        setTextError(err.detail);
      } else {
        setTextError('Could not submit text.');
      }
    },
  });

  const handleTextSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setTextFieldErrors({});
    setTextError(null);
    if (rawText.trim().length < 3) {
      setTextFieldErrors({ text: 'Paste at least 3 characters of transaction or receipt text.' });
      return;
    }
    textMutation.mutate();
  };

  return (
    <div className="finobix-page-in mx-auto w-full max-w-3xl space-y-6">
      <PageHeader
        eyebrow="New Entry"
        title="Add transaction"
        subtitle="Enter an expense manually, upload a receipt photo, or paste a bank message"
      />

      {/* Segmented Pill Tray Tabs */}
      <div
        role="tablist"
        aria-label="Entry method"
        className="inline-flex flex-wrap gap-1.5 rounded-[10px] bg-[var(--color-surface-pill)] p-1.5"
      >
        {(
          [
            ['manual', 'Manual entry', PenLine],
            ['receipt', 'Upload receipt', ImagePlus],
            ['text', 'Paste text', FileText],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`inline-flex h-[36px] items-center gap-2 rounded-[6px] px-3.5 text-xs font-semibold uppercase tracking-[0.04em] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
              tab === id
                ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                : 'bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle hover:shadow-control'
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Manual entry */}
      {tab === 'manual' ? (
        <div className="finobix-card-elevated w-full p-6 sm:p-8">
          {lastCreatedId ? (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#42C251]/40 bg-[#42C251]/10 px-4 py-3 text-xs text-[var(--color-ink-primary)]">
              <span className="font-medium">Transaction saved to your ledger.</span>
              <Link to="/transactions" className="font-semibold underline">
                View in statement
              </Link>
            </div>
          ) : null}

          {manualFormError ? (
            <div
              role="alert"
              className="mb-5 rounded-[10px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-xs text-[var(--color-danger-text)]"
            >
              {manualFormError}
            </div>
          ) : null}

          <form onSubmit={handleManualSubmit} className="space-y-5">
            {/* Direction & Amount */}
            <div className="grid gap-4 sm:grid-cols-2 sm:items-start">
              <div>
                <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  Type
                </span>
                <div className="mt-1.5 grid h-[42px] grid-cols-2 gap-1 rounded-[8px] bg-[var(--color-surface-pill)] p-1">
                  {(['debit', 'credit'] as const).map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => {
                        setDirection(dir);
                        if (dir === 'credit' && categoryId === 'food') setCategoryId('salary');
                        if (dir === 'debit' && (categoryId === 'salary' || categoryId === 'income'))
                          setCategoryId('food');
                      }}
                      className={`flex items-center justify-center rounded-[6px] text-xs font-semibold transition ${
                        direction === dir
                          ? dir === 'debit'
                            ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                            : 'bg-[#42C251] text-white shadow-control'
                          : 'text-[var(--color-ink-secondary)] hover:text-[var(--color-ink-primary)]'
                      }`}
                    >
                      {dir === 'debit' ? 'Spent (Debit)' : 'Received (Credit)'}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="manual-amount"
                >
                  Amount (₹)
                </label>
                <input
                  id="manual-amount"
                  type="text"
                  inputMode="decimal"
                  required
                  aria-invalid={Boolean(manualFieldErrors.amountPaise)}
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  placeholder="0.00"
                  className={`font-num mt-1.5 text-base font-semibold ${FINOBIX_INPUT_CLASS}`}
                />
                {manualFieldErrors.amountPaise ? (
                  <p className="mt-1 text-xs text-[var(--color-danger-text)]">
                    {manualFieldErrors.amountPaise}
                  </p>
                ) : null}
              </div>
            </div>

            {/* Date, Time, Category */}
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="manual-date"
                >
                  Date (IST)
                </label>
                <input
                  id="manual-date"
                  type="date"
                  required
                  value={dateInput}
                  onChange={(e) => setDateInput(e.target.value)}
                  className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                />
              </div>

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="manual-time"
                >
                  Time (IST)
                </label>
                <input
                  id="manual-time"
                  type="time"
                  required
                  value={timeInput}
                  onChange={(e) => setTimeInput(e.target.value)}
                  className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                />
              </div>

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="manual-category"
                >
                  Category
                </label>
                <select
                  id="manual-category"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className={`mt-1.5 ${FINOBIX_SELECT_CLASS}`}
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {manualFieldErrors.occurredAt ? (
              <p className="text-xs text-[var(--color-danger-text)]">{manualFieldErrors.occurredAt}</p>
            ) : null}

            {/* Merchant & Channel */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="manual-merchant"
                >
                  Merchant / Counterparty
                </label>
                <input
                  id="manual-merchant"
                  type="text"
                  maxLength={120}
                  value={counterparty}
                  onChange={(e) => setCounterparty(e.target.value)}
                  placeholder="e.g. Blue Tokai, BigBasket"
                  className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                />
                {manualFieldErrors.counterparty ? (
                  <p className="mt-1 text-xs text-[var(--color-danger-text)]">
                    {manualFieldErrors.counterparty}
                  </p>
                ) : null}
              </div>

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="manual-channel"
                >
                  Payment method
                </label>
                <select
                  id="manual-channel"
                  value={channel}
                  onChange={(e) => setChannel(e.target.value as PaymentChannel)}
                  className={`mt-1.5 ${FINOBIX_SELECT_CLASS}`}
                >
                  {(Object.keys(CHANNEL_LABELS) as PaymentChannel[]).map((ch) => (
                    <option key={ch} value={ch}>
                      {CHANNEL_LABELS[ch]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Optional Account details */}
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="manual-bank"
                >
                  Bank / Issuer <span className="font-normal lowercase text-[var(--color-ink-soft)]">(optional)</span>
                </label>
                <select
                  id="manual-bank"
                  value={institution}
                  onChange={(e) => setInstitution(e.target.value)}
                  className={`mt-1.5 ${FINOBIX_SELECT_CLASS}`}
                >
                  <option value="">None / Cash</option>
                  {INSTITUTIONS.map((inst) => (
                    <option key={inst.code} value={inst.code}>
                      {inst.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="manual-kind"
                >
                  Account type
                </label>
                <select
                  id="manual-kind"
                  value={accountKind}
                  onChange={(e) => setAccountKind(e.target.value as AccountKind)}
                  className={`mt-1.5 ${FINOBIX_SELECT_CLASS}`}
                >
                  <option value="unknown">Unspecified</option>
                  <option value="bank">Bank account</option>
                  <option value="card">Card</option>
                  <option value="wallet">Wallet</option>
                </select>
              </div>

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="manual-last4"
                >
                  Last 4 digits
                </label>
                <input
                  id="manual-last4"
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={accountLast4}
                  onChange={(e) => setAccountLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="1234"
                  className={`font-num mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                />
                {manualFieldErrors.accountLast4 ? (
                  <p className="mt-1 text-xs text-[var(--color-danger-text)]">
                    {manualFieldErrors.accountLast4}
                  </p>
                ) : null}
              </div>
            </div>

            {/* Note */}
            <div>
              <label
                className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                htmlFor="manual-note"
              >
                Note <span className="font-normal lowercase text-[var(--color-ink-soft)]">(optional)</span>
              </label>
              <textarea
                id="manual-note"
                rows={2}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Lunch with team, split later…"
                className={`mt-1.5 ${FINOBIX_TEXTAREA_CLASS}`}
              />
            </div>

            <div className="flex items-center justify-between border-t border-[var(--color-border-faded)] pt-4">
              <span className="text-[11px] text-[var(--color-ink-soft)]">Protected against double-submit</span>
              <button
                type="submit"
                disabled={manualMutation.isPending}
                className={`${FINOBIX_PRIMARY_BTN_CLASS} px-5`}
              >
                {manualMutation.isPending ? 'Saving…' : 'Save entry'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Tab 2: Upload receipt */}
      {tab === 'receipt' ? (
        <div className="w-full space-y-5">
          <div className="finobix-card-elevated p-6 sm:p-8">
            <button
              type="button"
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                selectFile(e.dataTransfer.files?.[0] ?? null);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`flex w-full cursor-pointer flex-col items-center justify-center rounded-[12px] border-2 border-dashed px-6 py-10 text-center transition ${
                dragActive
                  ? 'border-[#42C251] bg-[#42C251]/10'
                  : 'border-[var(--color-border)] bg-[var(--color-surface-subtle)] hover:border-[var(--color-border-focus)]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
                className="hidden"
                onChange={(e) => selectFile(e.target.files?.[0] ?? null)}
              />
              {filePreviewUrl ? (
                <div className="space-y-3">
                  <img
                    src={filePreviewUrl}
                    alt="Selected receipt preview"
                    className="mx-auto max-h-56 rounded-[10px] object-contain shadow-subtle"
                  />
                  <p className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    {selectedFile?.name} ({((selectedFile?.size ?? 0) / 1024 / 1024).toFixed(2)} MB) · Click to change
                  </p>
                </div>
              ) : (
                <>
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-[12px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle">
                    <Upload className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <p className="text-sm font-semibold text-[var(--color-ink-primary)]">
                    Drop a receipt image here, or click to browse
                  </p>
                  <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
                    JPEG, PNG, WebP, or HEIC up to 10 MB
                  </p>
                </>
              )}
            </button>

            {receiptError ? (
              <p role="alert" className="mt-3 text-xs text-[var(--color-danger-text)]">
                {receiptError}
              </p>
            ) : null}

            <div className="mt-4">
              <label
                className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                htmlFor="receipt-note"
              >
                Note{' '}
                <span className="font-normal lowercase text-[var(--color-ink-soft)]">
                  (optional context for extraction)
                </span>
              </label>
              <input
                id="receipt-note"
                type="text"
                maxLength={500}
                value={receiptNote}
                onChange={(e) => setReceiptNote(e.target.value)}
                placeholder="e.g. Paid via HDFC credit card"
                className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
              />
            </div>

            {uploadProgress !== null ? (
              <div className="mt-4 space-y-1.5">
                <div className="flex justify-between text-xs text-[var(--color-ink-secondary)]">
                  <span>Uploading…</span>
                  <span className="font-num">{uploadProgress}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-[var(--color-surface-muted)]">
                  <div
                    className="h-full bg-[#42C251] transition-all"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              </div>
            ) : null}

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                disabled={!selectedFile || uploadMutation.isPending}
                onClick={() => uploadMutation.mutate()}
                className={`${FINOBIX_PRIMARY_BTN_CLASS} px-5`}
              >
                {uploadMutation.isPending ? 'Uploading…' : 'Upload & extract'}
              </button>
            </div>
          </div>

          {activeReceiptCaptureId ? <CapturePoller captureId={activeReceiptCaptureId} /> : null}
        </div>
      ) : null}

      {/* Tab 3: Paste text */}
      {tab === 'text' ? (
        <div className="w-full space-y-5">
          <div className="finobix-card-elevated p-6 sm:p-8">
            {textError ? (
              <div
                role="alert"
                className="mb-4 rounded-[10px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-xs text-[var(--color-danger-text)]"
              >
                {textError}
              </div>
            ) : null}

            <form onSubmit={handleTextSubmit} className="space-y-4">
              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="capture-text"
                >
                  Bank alert, UPI message, or receipt text
                </label>
                <textarea
                  id="capture-text"
                  rows={5}
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  maxLength={20000}
                  placeholder="Paste SMS, email snippet, or UPI confirmation text here…"
                  className={`mt-1.5 ${FINOBIX_TEXTAREA_CLASS}`}
                />
                {textFieldErrors.text ? (
                  <p className="mt-1 text-xs text-[var(--color-danger-text)]">{textFieldErrors.text}</p>
                ) : null}
              </div>

              <div>
                <label
                  className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  htmlFor="text-note"
                >
                  Note <span className="font-normal lowercase text-[var(--color-ink-soft)]">(optional)</span>
                </label>
                <input
                  id="text-note"
                  type="text"
                  maxLength={500}
                  value={textNote}
                  onChange={(e) => setTextNote(e.target.value)}
                  placeholder="Optional note…"
                  className={`mt-1.5 ${FINOBIX_INPUT_CLASS}`}
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={textMutation.isPending}
                  className={`${FINOBIX_PRIMARY_BTN_CLASS} px-5`}
                >
                  {textMutation.isPending ? 'Submitting…' : 'Extract transaction'}
                </button>
              </div>
            </form>
          </div>

          {activeTextCaptureId ? <CapturePoller captureId={activeTextCaptureId} /> : null}
        </div>
      ) : null}

      {/* Recent Captures list for receipt / text tabs */}
      {tab === 'receipt' || tab === 'text' ? (
        <section className="w-full space-y-3">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
            Recent captures
          </h2>
          {capturesListQuery.isError ? (
            <ErrorBanner
              title="Could not load recent captures"
              message={
                capturesListQuery.error instanceof ApiClientError
                  ? capturesListQuery.error.detail
                  : 'Failed to load captures.'
              }
              onRetry={() => void capturesListQuery.refetch()}
            />
          ) : capturesListQuery.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : (capturesListQuery.data?.length ?? 0) === 0 ? (
            <EmptyState
              icon={<Clock className="h-5 w-5" />}
              title="No captures yet"
              description="Uploaded receipts and pasted text entries will appear here with their extraction status."
            />
          ) : (
            <ul className="finobix-card divide-y divide-[var(--color-border-faded)] overflow-hidden">
              {capturesListQuery.data!.slice(0, 10).map((cap) => (
                <li key={cap.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold uppercase text-[var(--color-ink-primary)]">{cap.kind}</span>
                      <CaptureStatusPill status={cap.status} />
                      <span className="text-[var(--color-ink-secondary)]">
                        {formatIstDateTime(cap.createdAt)}
                      </span>
                    </div>
                    {cap.error ? (
                      <p
                        className={`mt-1 truncate ${
                          cap.status === 'no_transaction'
                            ? 'text-[var(--color-warning-text)]'
                            : 'text-[var(--color-danger-text)]'
                        }`}
                        title={cap.error}
                      >
                        {cap.error}
                      </p>
                    ) : cap.note ? (
                      <p className="mt-1 truncate text-[var(--color-ink-secondary)]">{cap.note}</p>
                    ) : null}
                  </div>
                  {cap.status === 'done' ? (
                    <Link
                      to="/transactions"
                      className="shrink-0 font-semibold text-[var(--color-positive-text)] hover:underline"
                    >
                      View
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
