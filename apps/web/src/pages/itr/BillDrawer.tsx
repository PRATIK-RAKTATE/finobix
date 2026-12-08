import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, FileInput, RefreshCw, X } from 'lucide-react';
import type { ItrBillDto, ItrBillEdits } from '@finobix/contracts';
import { useToast } from '../../components/Toast';
import { Drawer, DownloadButton, FilePreview, Pill, SectionTitle, UnlockForm, errorText } from '../../components/itr/ItrUi';
import { ErrorBanner, FINOBIX_INPUT_CLASS, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, FINOBIX_SELECT_CLASS, FINOBIX_TEXTAREA_CLASS, Skeleton } from '../../components/ui';
import { formatIstDate } from '../../lib/date';
import { ITR_DOCUMENT_TYPES, ITR_SECTIONS, billStatusLabel, formatForeign, itrApi, itrKeys, type ItrDocumentType, type ItrSection } from '../../lib/itr';
import { formatPaise, paiseToRupeeInput, parseRupeesToPaise } from '../../lib/money';
import { BillStatusPill } from './billUi';

type Fields = NonNullable<ItrBillDto['fields']>;
const TEXT_FIELDS = ['title', 'vendorName', 'description', 'purpose'] as const;
const NULLABLE_TEXT = ['vendorGstin', 'invoiceNumber', 'paymentMethod'] as const;
const MONEY_FIELDS = ['totalPaise', 'subtotalPaise', 'cgstPaise', 'sgstPaise', 'igstPaise', 'taxTotalPaise'] as const;
const MONEY_LABELS: Record<(typeof MONEY_FIELDS)[number], string> = {
  totalPaise: 'Total (₹)',
  subtotalPaise: 'Subtotal (₹)',
  cgstPaise: 'CGST (₹)',
  sgstPaise: 'SGST (₹)',
  igstPaise: 'IGST (₹)',
  taxTotalPaise: 'Tax total (₹)',
};

type Form = Record<(typeof TEXT_FIELDS)[number] | (typeof NULLABLE_TEXT)[number] | (typeof MONEY_FIELDS)[number], string> & {
  documentType: ItrDocumentType;
  itrSection: ItrSection;
  invoiceDate: string;
};

function toForm(f: Fields | null): Form {
  return {
    documentType: f?.documentType ?? 'other',
    itrSection: f?.itrSection ?? 'unknown',
    title: f?.title ?? '',
    vendorName: f?.vendorName ?? '',
    description: f?.description ?? '',
    purpose: f?.purpose ?? '',
    vendorGstin: f?.vendorGstin ?? '',
    invoiceNumber: f?.invoiceNumber ?? '',
    paymentMethod: f?.paymentMethod ?? '',
    invoiceDate: f?.invoiceDate ?? '',
    totalPaise: f?.totalPaise == null ? '' : paiseToRupeeInput(f.totalPaise),
    subtotalPaise: f?.subtotalPaise == null ? '' : paiseToRupeeInput(f.subtotalPaise),
    cgstPaise: f?.cgstPaise == null ? '' : paiseToRupeeInput(f.cgstPaise),
    sgstPaise: f?.sgstPaise == null ? '' : paiseToRupeeInput(f.sgstPaise),
    igstPaise: f?.igstPaise == null ? '' : paiseToRupeeInput(f.igstPaise),
    taxTotalPaise: f?.taxTotalPaise == null ? '' : paiseToRupeeInput(f.taxTotalPaise),
  };
}

/** Empty → null, "0" → 0, otherwise integer paise. */
function parseOptionalPaise(raw: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.replace(/[₹,\s]/g, '');
  if (!trimmed) return { ok: true, value: null };
  if (/^0+(\.0{0,2})?$/.test(trimmed)) return { ok: true, value: 0 };
  const parsed = parseRupeesToPaise(trimmed);
  return parsed.ok ? { ok: true, value: parsed.paise } : { ok: false, error: parsed.error };
}

function diff(bill: ItrBillDto, form: Form): { edits: ItrBillEdits; errors: Record<string, string> } {
  const f = bill.fields;
  const edits: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  if (form.documentType !== (f?.documentType ?? 'other')) edits.documentType = form.documentType;
  if (form.itrSection !== (f?.itrSection ?? 'unknown')) edits.itrSection = form.itrSection;
  for (const key of TEXT_FIELDS) if (form[key].trim() !== (f?.[key] ?? '')) edits[key] = form[key].trim();
  for (const key of NULLABLE_TEXT) {
    const value = form[key].trim() || null;
    if (value !== (f?.[key] ?? null)) edits[key] = value;
  }
  const date = form.invoiceDate || null;
  if (date !== (f?.invoiceDate ?? null)) edits.invoiceDate = date;
  for (const key of MONEY_FIELDS) {
    const parsed = parseOptionalPaise(form[key]);
    if (!parsed.ok) errors[key] = parsed.error;
    else if (parsed.value !== (f?.[key] ?? null)) edits[key] = parsed.value;
  }
  return { edits: edits as ItrBillEdits, errors };
}

function Label({ children, htmlFor }: { children: string; htmlFor: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
      {children}
    </label>
  );
}

export function BillDrawer({ billId, onClose, onOpenBill }: { billId: string | null; onClose: () => void; onOpenBill?: (id: string) => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const billQuery = useQuery({
    queryKey: itrKeys.bill(billId ?? ''),
    queryFn: () => itrApi.bill(billId!),
    enabled: !!billId,
    refetchInterval: (q) => (q.state.data && ['candidate', 'processing'].includes(q.state.data.status) ? 3000 : false),
  });
  const bill = billQuery.data;
  const [form, setForm] = useState<Form>(() => toForm(null));
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (bill) {
      setForm(toForm(bill.fields));
      setErrors({});
    }
  }, [bill?.id, bill?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => queryClient.invalidateQueries({ queryKey: itrKeys.all });
  const onError = (title: string) => (err: unknown) => toast({ title, description: errorText(err, 'Try again.'), variant: 'error' });

  const save = useMutation({
    mutationFn: (edits: ItrBillEdits) => itrApi.editBill(bill!.id, edits),
    onSuccess: async () => {
      await refresh();
      toast({ title: 'Bill updated', variant: 'success' });
    },
    onError: onError('Could not save'),
  });
  const action = useMutation({
    mutationFn: (a: 'approve' | 'reject' | 'reextract') => itrApi.billAction(bill!.id, a),
    onSuccess: async (_r, a) => {
      await refresh();
      toast({ title: a === 'approve' ? 'Bill approved' : a === 'reject' ? 'Bill rejected' : 'Re-extraction queued', variant: 'success' });
    },
    onError: onError('Action failed'),
  });
  const unlock = useMutation({
    mutationFn: ({ password, remember }: { password: string; remember: boolean }) => itrApi.unlockBill(bill!.id, password, remember),
    onSuccess: async () => {
      await refresh();
      toast({ title: 'Unlocking — extraction queued', variant: 'success' });
    },
    onError: onError('Unlock failed'),
  });
  const importStatement = useMutation({
    mutationFn: () => itrApi.importStatementFromEmail(bill!.fy, bill!.id),
    onSuccess: async (statement) => {
      await refresh();
      toast({ title: 'Statement queued', description: statement.filename, variant: 'success' });
    },
    onError: onError('Import failed'),
  });

  const submit = (then?: 'approve') => {
    if (!bill) return;
    const result = diff(bill, form);
    setErrors(result.errors);
    if (Object.keys(result.errors).length) return;
    const hasEdits = Object.keys(result.edits).length > 0;
    if (!hasEdits && !then) {
      toast({ title: 'Nothing changed', variant: 'info' });
      return;
    }
    if (hasEdits) {
      save.mutate(result.edits, { onSuccess: () => then && action.mutate(then) });
    } else if (then) action.mutate(then);
  };

  const busy = save.isPending || action.isPending || unlock.isPending;
  const processing = bill && ['candidate', 'processing'].includes(bill.status);
  const isStatementDoc = bill?.fields && ['bank_statement', 'card_statement'].includes(bill.fields.documentType);
  const set = (key: keyof Form) => (e: { target: { value: string } }) => setForm((prev) => ({ ...prev, [key]: e.target.value }));

  return (
    <Drawer
      open={!!billId}
      onClose={onClose}
      wide
      title={bill ? bill.fields?.title || bill.fields?.vendorName || bill.filename : 'Bill'}
      subtitle={
        bill ? (
          <span className="flex flex-wrap items-center gap-2">
            <BillStatusPill status={bill.status} />
            {bill.duplicateOf ? <Pill tone="warning">Duplicate</Pill> : null}
            <span>{bill.origin === 'gmail' ? `Gmail · ${bill.fromEmail}` : bill.origin === 'capture' ? 'Receipt capture' : 'Upload'}</span>
            {bill.foundIn ? <span>· found in {bill.foundIn}</span> : null}
          </span>
        ) : null
      }
      footer={
        bill ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={busy || !!processing} onClick={() => action.mutate('reextract')}>
                <RefreshCw className="h-3.5 w-3.5" /> Re-extract
              </button>
              {bill.status !== 'rejected' ? (
                <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={busy} onClick={() => action.mutate('reject')}>
                  <X className="h-3.5 w-3.5" /> Reject
                </button>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={busy || !!processing} onClick={() => submit()}>
                Save edits
              </button>
              <button type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={busy || !!processing || bill.status === 'approved'} onClick={() => submit('approve')}>
                <Check className="h-3.5 w-3.5" /> {bill.status === 'approved' ? 'Approved' : 'Save & approve'}
              </button>
            </div>
          </div>
        ) : null
      }
    >
      {billQuery.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : billQuery.isError ? (
        <ErrorBanner message={errorText(billQuery.error, 'Could not load the bill.')} onRetry={() => void billQuery.refetch()} />
      ) : bill ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4">
            {bill.hasOriginal ? (
              <>
                <FilePreview path={itrApi.billFilePath(bill.id)} mimeType={bill.mimeType} filename={bill.filename} className="h-[520px]" />
                <DownloadButton path={itrApi.billFilePath(bill.id)} filename={bill.filename}>
                  Download original
                </DownloadButton>
              </>
            ) : (
              <p className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4 text-xs text-[var(--color-ink-secondary)]">
                The original file is not stored for this bill.
              </p>
            )}
            <div className="space-y-1 text-xs text-[var(--color-ink-secondary)]">
              <p>
                <span className="font-semibold">File:</span> {bill.filename}
                {bill.pages ? ` (pages ${bill.pages.from}–${bill.pages.to})` : ''}
              </p>
              {bill.subject ? (
                <p>
                  <span className="font-semibold">Email:</span> {bill.subject} · {formatIstDate(bill.emailDate)}
                </p>
              ) : null}
              {bill.duplicateOf ? (
                <p>
                  <span className="font-semibold">Duplicate of:</span>{' '}
                  <button type="button" className="underline" onClick={() => onOpenBill?.(bill.duplicateOf!)}>
                    open primary bill
                  </button>
                </p>
              ) : null}
            </div>
          </div>

          <div className="space-y-5">
            {bill.error ? <ErrorBanner title="Extraction error" message={bill.error} /> : null}
            {processing ? (
              <p className="rounded-[10px] border border-[#375390]/30 bg-[#375390]/10 p-3 text-xs text-[var(--color-accent-navy)]">
                {billStatusLabel(bill.status)} — fields will appear when extraction finishes.
              </p>
            ) : null}
            {bill.status === 'needs_password' ? (
              <UnlockForm pending={unlock.isPending} onSubmit={(password, remember) => unlock.mutate({ password, remember })} />
            ) : null}

            {bill.validation && bill.validation.issues.length ? (
              <div className="rounded-[10px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3">
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[var(--color-warning-text)]">
                  <AlertTriangle className="h-3.5 w-3.5" /> Validation {bill.validation.passed ? 'notes' : 'issues'}
                </p>
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-[var(--color-warning-text)]">
                  {bill.validation.issues.map((issue, i) => (
                    <li key={i}>
                      {issue.message}
                      {issue.field ? ` (${issue.field})` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {bill.payment ? (
              <div className="rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3 text-xs text-[var(--color-ink-secondary)]">
                <span className="font-semibold text-[var(--color-ink-primary)]">Payment: </span>
                {bill.payment.status === 'found'
                  ? `Paid${bill.payment.paidOn ? ` on ${bill.payment.paidOn}` : ''}${bill.payment.via ? ` via ${bill.payment.via}` : ''}`
                  : bill.payment.status === 'suggested'
                    ? 'A matching payment is suggested — review it in Payment matches.'
                    : 'No matching payment found yet.'}
                {bill.payment.status !== 'none' ? (
                  <Link to={`/itr?tab=payments&fy=${bill.fy}`} className="ml-2 font-semibold underline">
                    Review
                  </Link>
                ) : null}
              </div>
            ) : null}

            {isStatementDoc && bill.documentSource === 'attachment' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#375390]/30 bg-[#375390]/10 p-3 text-xs text-[var(--color-accent-navy)]">
                <span>This looks like a statement. Import it to match its debits against your bills.</span>
                <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} disabled={importStatement.isPending} onClick={() => importStatement.mutate()}>
                  <FileInput className="h-3.5 w-3.5" /> Import as statement
                </button>
              </div>
            ) : null}

            <div>
              <SectionTitle>Extracted fields</SectionTitle>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="bill-type">Document type</Label>
                  <select id="bill-type" value={form.documentType} onChange={set('documentType')} className={FINOBIX_SELECT_CLASS}>
                    {ITR_DOCUMENT_TYPES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="bill-section">ITR section (confirm with your CA)</Label>
                  <select id="bill-section" value={form.itrSection} onChange={set('itrSection')} className={FINOBIX_SELECT_CLASS}>
                    {ITR_SECTIONS.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="bill-title">Title</Label>
                  <input id="bill-title" value={form.title} onChange={set('title')} maxLength={200} className={FINOBIX_INPUT_CLASS} />
                </div>
                <div>
                  <Label htmlFor="bill-vendor">Vendor</Label>
                  <input id="bill-vendor" value={form.vendorName} onChange={set('vendorName')} maxLength={300} className={FINOBIX_INPUT_CLASS} />
                </div>
                <div>
                  <Label htmlFor="bill-invno">Invoice number</Label>
                  <input id="bill-invno" value={form.invoiceNumber} onChange={set('invoiceNumber')} maxLength={500} className={FINOBIX_INPUT_CLASS} />
                </div>
                <div>
                  <Label htmlFor="bill-date">Invoice date</Label>
                  <input id="bill-date" type="date" value={form.invoiceDate} onChange={set('invoiceDate')} className={FINOBIX_INPUT_CLASS} />
                </div>
                <div>
                  <Label htmlFor="bill-gstin">Vendor GSTIN</Label>
                  <input id="bill-gstin" value={form.vendorGstin} onChange={set('vendorGstin')} maxLength={500} className={FINOBIX_INPUT_CLASS} />
                </div>
                <div>
                  <Label htmlFor="bill-method">Payment method</Label>
                  <input id="bill-method" value={form.paymentMethod} onChange={set('paymentMethod')} maxLength={500} className={FINOBIX_INPUT_CLASS} />
                </div>
                {MONEY_FIELDS.map((key) => (
                  <div key={key}>
                    <Label htmlFor={`bill-${key}`}>{MONEY_LABELS[key]}</Label>
                    <input
                      id={`bill-${key}`}
                      inputMode="decimal"
                      value={form[key]}
                      onChange={set(key)}
                      placeholder="—"
                      className={`${FINOBIX_INPUT_CLASS} font-num ${errors[key] ? 'border-[var(--color-danger-border)]' : ''}`}
                    />
                    {errors[key] ? <p className="mt-1 text-[11px] text-[var(--color-danger-text)]">{errors[key]}</p> : null}
                  </div>
                ))}
                <div className="sm:col-span-2">
                  <Label htmlFor="bill-desc">Description</Label>
                  <textarea id="bill-desc" rows={2} value={form.description} onChange={set('description')} maxLength={2000} className={FINOBIX_TEXTAREA_CLASS} />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="bill-purpose">Purpose</Label>
                  <textarea id="bill-purpose" rows={2} value={form.purpose} onChange={set('purpose')} maxLength={2000} className={FINOBIX_TEXTAREA_CLASS} />
                </div>
              </div>
              {bill.fields?.foreignAmount ? (
                <p className="mt-3 text-xs text-[var(--color-ink-secondary)]">
                  Foreign amount: <span className="font-num font-semibold">{formatForeign(bill.fields.foreignAmount)}</span> (keep the INR total empty for foreign bills)
                </p>
              ) : null}
            </div>

            {bill.fields?.lineItems.length ? (
              <div>
                <SectionTitle>Line items</SectionTitle>
                <ul className="divide-y divide-[var(--color-border-faded)] rounded-[10px] border border-[var(--color-border-faded)] text-xs">
                  {bill.fields.lineItems.map((item, i) => (
                    <li key={i} className="flex justify-between gap-3 px-3 py-2">
                      <span className="text-[var(--color-ink-primary)]">{item.description}</span>
                      <span className="font-num shrink-0 text-[var(--color-ink-secondary)]">{item.amountPaise == null ? '—' : formatPaise(item.amountPaise)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {bill.evidence.length ? (
              <div>
                <SectionTitle>Where the AI found it</SectionTitle>
                <ul className="space-y-2">
                  {bill.evidence.map((e, i) => (
                    <li key={i} className="rounded-[8px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] px-3 py-2 text-xs">
                      <span className="font-semibold text-[var(--color-ink-secondary)]">{e.field}: </span>
                      <q className="text-[var(--color-ink-primary)]">{e.quote}</q>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}
