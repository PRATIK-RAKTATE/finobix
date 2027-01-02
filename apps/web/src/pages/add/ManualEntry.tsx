import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowUpRight, ChevronDown } from 'lucide-react';
import { INSTITUTIONS, institutionName } from '@finobix/constants';
import type { AccountKind, PaymentChannel, TransactionDirection } from '@finobix/contracts';
import { LazyTransactionDrawer } from '../../components/LazyTransactionDrawer';
import { FINOBIX_PRIMARY_BTN_CLASS } from '../../components/ui';
import { api, ApiClientError, type ApiTransaction } from '../../lib/api';
import { CHANNEL_LABELS, useCategoryList } from '../../lib/categories';
import { getIstParts, istInputsToIso } from '../../lib/date';
import { parseRupeesToPaise } from '../../lib/money';
import { invalidateFinanceQueries } from '../../lib/queries';
import { Field, FormError, INPUT_CLASS, INVALID_CLASS, LABEL_CLASS, SELECT_CLASS, TEXTAREA_CLASS } from './Field';
import { SavedTransaction } from './SavedTransaction';

const INCOME_CATEGORIES = ['salary', 'income'];
const DEFAULT_CATEGORY: Record<TransactionDirection, string> = { debit: 'food', credit: 'salary' };
const DETAIL_FIELDS = ['institution', 'accountKind', 'accountLast4', 'note'];

const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = {
  unknown: 'Not set',
  bank: 'Bank account',
  card: 'Card',
  wallet: 'Wallet',
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function ManualEntry() {
  const categories = useCategoryList();
  const queryClient = useQueryClient();
  const formRef = useRef<HTMLFormElement | null>(null);

  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [direction, setDirection] = useState<TransactionDirection>('debit');
  const [amountInput, setAmountInput] = useState('');
  const [dateInput, setDateInput] = useState(() => getIstParts().ymd);
  const [timeInput, setTimeInput] = useState(() => getIstParts().hm);
  const [chosenCategory, setChosenCategory] = useState(DEFAULT_CATEGORY.debit);
  const [counterparty, setCounterparty] = useState('');
  const [channel, setChannel] = useState<PaymentChannel>('upi');
  const [institution, setInstitution] = useState('');
  const [accountKind, setAccountKind] = useState<AccountKind>('unknown');
  const [accountLast4, setAccountLast4] = useState('');
  const [note, setNote] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<ApiTransaction | null>(null);
  const [openTx, setOpenTx] = useState<ApiTransaction | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const moveToError = useRef(false);

  // An admin can turn a category off; what is shown must be what is sent.
  const categoryId = categories.some((c) => c.id === chosenCategory)
    ? chosenCategory
    : (categories[0]?.id ?? 'uncategorized');
  const incomeCategories = categories.filter((c) => INCOME_CATEGORIES.includes(c.id));
  const otherCategories = categories.filter((c) => !INCOME_CATEGORIES.includes(c.id));
  // Income comes first for money received. Spending categories stay available there for refunds.
  const categoryGroups = [
    { label: 'Income', items: incomeCategories },
    { label: direction === 'credit' ? 'Refunds and other' : 'Spending', items: otherCategories },
  ];
  if (direction === 'debit') categoryGroups.reverse();

  const today = getIstParts().ymd;
  const yesterday = getIstParts(new Date(Date.now() - DAY_MS)).ymd;

  const showDetails = detailsOpen || DETAIL_FIELDS.some((key) => fieldErrors[key]);
  const detailsSummary = [
    institution ? institutionName(institution) : null,
    accountKind !== 'unknown' ? ACCOUNT_KIND_LABELS[accountKind] : null,
    accountLast4 ? `•••• ${accountLast4}` : null,
    note.trim() || null,
  ]
    .filter(Boolean)
    .join(' · ');

  const showErrors = (errors: Record<string, string>) => {
    moveToError.current = true;
    setFieldErrors(errors);
  };

  const clearError = (key: string) => {
    if (!fieldErrors[key]) return;
    if (DETAIL_FIELDS.includes(key)) setDetailsOpen(true);
    setFieldErrors(({ [key]: _cleared, ...rest }) => rest);
  };

  useEffect(() => {
    if (!moveToError.current) return;
    moveToError.current = false;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [fieldErrors]);

  const mutation = useMutation({
    mutationFn: (payload: Parameters<typeof api.createTransaction>[0]) =>
      api.createTransaction(payload, idempotencyKey),
    onSuccess: async (tx) => {
      await invalidateFinanceQueries(queryClient);
      setCreated(tx);
      setIdempotencyKey(crypto.randomUUID());
      setAmountInput('');
      setCounterparty('');
      setNote('');
      setAccountLast4('');
      setFieldErrors({});
      setFormError(null);
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        showErrors(err.fieldErrors);
        setFormError(err.detail);
      } else {
        setFormError('Could not save the transaction. Please try again.');
      }
    },
  });

  const changeDirection = (next: TransactionDirection) => {
    if (next === direction) return;
    setDirection(next);
    const isIncome = INCOME_CATEGORIES.includes(categoryId);
    if (next === 'debit' ? isIncome : categoryId === DEFAULT_CATEGORY.debit) {
      setChosenCategory(DEFAULT_CATEGORY[next]);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mutation.isPending) return;
    setFormError(null);
    setCreated(null);

    const amount = parseRupeesToPaise(amountInput);
    const errors: Record<string, string> = {};
    if (!amount.ok) errors.amountPaise = amount.error;
    if (!dateInput) errors.occurredAt = 'Pick a date.';
    else if (!timeInput) errors.occurredAt = 'Pick a time.';
    if (accountLast4 && !/^\d{4}$/.test(accountLast4)) errors.accountLast4 = 'Enter exactly 4 digits.';
    showErrors(errors);
    if (!amount.ok || Object.keys(errors).length > 0) return;

    mutation.mutate({
      direction,
      amountPaise: amount.paise,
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

  // Date and time are sent as one value, so the server reports one error for both.
  const timeMissing = Boolean(fieldErrors.occurredAt && dateInput && !timeInput);

  return (
    <div className="finobix-card-elevated p-4 sm:p-8">
      <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] sm:gap-4">
          <div role="group" aria-labelledby="manual-type-label">
            <span id="manual-type-label" className={LABEL_CLASS}>
              Type
            </span>
            <div className="mt-1.5 grid h-[48px] grid-cols-2 gap-1 rounded-[8px] bg-[var(--color-surface-muted)] p-1 sm:h-[60px]">
              {(['debit', 'credit'] as const).map((dir) => {
                const Icon = dir === 'debit' ? ArrowUpRight : ArrowDownLeft;
                return (
                  <button
                    key={dir}
                    type="button"
                    aria-pressed={direction === dir}
                    onClick={() => changeDirection(dir)}
                    className={`flex items-center justify-center gap-1.5 rounded-[6px] text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
                      direction !== dir
                        ? 'text-[var(--color-ink-secondary)] hover:text-[var(--color-ink-primary)]'
                        : dir === 'debit'
                          ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                          : 'bg-[#42C251] text-[#20294C] shadow-control'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    {dir === 'debit' ? 'Spent' : 'Received'}
                  </button>
                );
              })}
            </div>
          </div>

          <Field id="manual-amount" label="Amount" error={fieldErrors.amountPaise}>
            {(props) => (
              <div className="relative">
                <span
                  aria-hidden="true"
                  className="font-num pointer-events-none absolute inset-y-0 left-4 flex items-center text-2xl font-semibold text-[var(--color-ink-soft)]"
                >
                  ₹
                </span>
                <input
                  {...props}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-required="true"
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    clearError('amountPaise');
                  }}
                  placeholder="0.00"
                  className={`font-num h-[60px]! pl-11! text-[28px]! font-semibold tracking-tight placeholder:opacity-50 ${INPUT_CLASS} ${INVALID_CLASS}`}
                />
              </div>
            )}
          </Field>
        </div>

        <div className="grid gap-5 sm:grid-cols-2 sm:gap-4">
          <Field
            id="manual-counterparty"
            label={direction === 'debit' ? 'Paid to' : 'Received from'}
            optional
            error={fieldErrors.counterparty}
          >
            {(props) => (
              <input
                {...props}
                type="text"
                maxLength={120}
                value={counterparty}
                onChange={(e) => {
                  setCounterparty(e.target.value);
                  clearError('counterparty');
                }}
                placeholder={direction === 'debit' ? 'Shop, person or company' : 'Person or company'}
                className={`${INPUT_CLASS} ${INVALID_CLASS}`}
              />
            )}
          </Field>

          <Field id="manual-category" label="Category" error={fieldErrors.categoryId}>
            {(props) => (
              <select
                {...props}
                value={categoryId}
                onChange={(e) => {
                  setChosenCategory(e.target.value);
                  clearError('categoryId');
                }}
                className={`${SELECT_CLASS} ${INVALID_CLASS}`}
              >
                {categoryGroups.map((group) =>
                  group.items.length > 0 ? (
                    <optgroup key={group.label} label={group.label}>
                      {group.items.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : null,
                )}
              </select>
            )}
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 sm:gap-4">
          <Field
            id="manual-date"
            label="Date"
            error={timeMissing ? undefined : fieldErrors.occurredAt}
            hint={
              <span className="flex gap-1.5">
                {(
                  [
                    ['Today', today],
                    ['Yesterday', yesterday],
                  ] as const
                ).map(([label, ymd]) => (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={dateInput === ymd}
                    onClick={() => {
                      setDateInput(ymd);
                      if (!timeMissing) clearError('occurredAt');
                    }}
                    className={`h-8 rounded-[6px] border px-2 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
                      dateInput === ymd
                        ? 'border-[var(--color-border-focus)] bg-[var(--color-surface-subtle)] text-[var(--color-ink-primary)]'
                        : 'border-[var(--color-border-faded)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </span>
            }
          >
            {(props) => (
              <input
                {...props}
                type="date"
                aria-required="true"
                value={dateInput}
                onChange={(e) => {
                  setDateInput(e.target.value);
                  clearError('occurredAt');
                }}
                className={`${INPUT_CLASS} ${INVALID_CLASS}`}
              />
            )}
          </Field>

          <Field id="manual-time" label="Time (IST)" error={timeMissing ? fieldErrors.occurredAt : undefined}>
            {(props) => (
              <input
                {...props}
                type="time"
                aria-required="true"
                value={timeInput}
                onChange={(e) => {
                  setTimeInput(e.target.value);
                  clearError('occurredAt');
                }}
                className={`${INPUT_CLASS} ${INVALID_CLASS}`}
              />
            )}
          </Field>

          <Field
            id="manual-channel"
            label="Payment method"
            error={fieldErrors.channel}
            className="col-span-2 sm:col-span-1"
          >
            {(props) => (
              <select
                {...props}
                value={channel}
                onChange={(e) => {
                  setChannel(e.target.value as PaymentChannel);
                  clearError('channel');
                }}
                className={`${SELECT_CLASS} ${INVALID_CLASS}`}
              >
                {(Object.keys(CHANNEL_LABELS) as PaymentChannel[]).map((ch) => (
                  <option key={ch} value={ch}>
                    {CHANNEL_LABELS[ch]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>

        <div className="rounded-[10px] border border-[var(--color-border-faded)]">
          <button
            type="button"
            aria-expanded={showDetails}
            aria-controls="manual-details"
            onClick={() => setDetailsOpen(!showDetails)}
            className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-[10px] px-4 py-2.5 text-left transition hover:bg-[var(--color-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
          >
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-[var(--color-ink-primary)]">Account and note</span>
              {!showDetails ? (
                <span className="block truncate text-xs text-[var(--color-ink-secondary)]">
                  {detailsSummary || 'Optional'}
                </span>
              ) : null}
            </span>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-[var(--color-ink-secondary)] transition-transform ${showDetails ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>

          <div id="manual-details" hidden={!showDetails} className="px-4 pb-4 pt-2">
            <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 sm:gap-4">
              <Field
                id="manual-bank"
                label="Bank"
                error={fieldErrors.institution}
                className="col-span-2 sm:col-span-1"
              >
                {(props) => (
                  <select
                    {...props}
                    value={institution}
                    onChange={(e) => {
                      setInstitution(e.target.value);
                      clearError('institution');
                    }}
                    className={`${SELECT_CLASS} ${INVALID_CLASS}`}
                  >
                    <option value="">None or cash</option>
                    {INSTITUTIONS.map((inst) => (
                      <option key={inst.code} value={inst.code}>
                        {inst.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>

              <Field id="manual-kind" label="Account type" error={fieldErrors.accountKind}>
                {(props) => (
                  <select
                    {...props}
                    value={accountKind}
                    onChange={(e) => {
                      setAccountKind(e.target.value as AccountKind);
                      clearError('accountKind');
                    }}
                    className={`${SELECT_CLASS} ${INVALID_CLASS}`}
                  >
                    {(Object.keys(ACCOUNT_KIND_LABELS) as AccountKind[]).map((kind) => (
                      <option key={kind} value={kind}>
                        {ACCOUNT_KIND_LABELS[kind]}
                      </option>
                    ))}
                  </select>
                )}
              </Field>

              <Field id="manual-last4" label="Last 4 digits" error={fieldErrors.accountLast4}>
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={4}
                    value={accountLast4}
                    onChange={(e) => {
                      setAccountLast4(e.target.value.replace(/\D/g, '').slice(0, 4));
                      clearError('accountLast4');
                    }}
                    placeholder="1234"
                    className={`font-num ${INPUT_CLASS} ${INVALID_CLASS}`}
                  />
                )}
              </Field>
            </div>

            <Field id="manual-note" label="Note" error={fieldErrors.note} className="mt-5 sm:mt-4">
              {(props) => (
                <textarea
                  {...props}
                  rows={2}
                  maxLength={500}
                  value={note}
                  onChange={(e) => {
                    setNote(e.target.value);
                    clearError('note');
                  }}
                  placeholder="Lunch with team, split later"
                  className={`block ${TEXTAREA_CLASS} ${INVALID_CLASS}`}
                />
              )}
            </Field>
          </div>
        </div>

        {/* Next to the button, where the person is looking after pressing it. */}
        {formError ? <FormError message={formError} /> : null}
        <div role="status" className="empty:hidden">
          {created ? <SavedTransaction title="Saved" transaction={created} onOpen={() => setOpenTx(created)} /> : null}
        </div>

        <button
          type="submit"
          disabled={mutation.isPending}
          className={`${FINOBIX_PRIMARY_BTN_CLASS} max-sm:h-[48px] max-sm:w-full sm:ml-auto sm:flex sm:px-6`}
        >
          {mutation.isPending ? 'Saving…' : 'Save transaction'}
        </button>
      </form>

      <LazyTransactionDrawer
        transaction={openTx}
        onClose={() => setOpenTx(null)}
        onUpdated={(tx) => {
          setOpenTx(tx);
          setCreated(tx);
        }}
        onDeleted={() => {
          setOpenTx(null);
          setCreated(null);
        }}
      />
    </div>
  );
}
