import { useState } from 'react';
import type { ItrColumnMapping, ItrStatementDto } from '@finobix/contracts';
import { FINOBIX_INPUT_CLASS, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SELECT_CLASS } from '../../components/ui';

const COLUMNS: { key: keyof Omit<ItrColumnMapping, 'sheet' | 'headerRow'>; label: string; required?: boolean }[] = [
  { key: 'date', label: 'Date', required: true },
  { key: 'narration', label: 'Narration / description', required: true },
  { key: 'debit', label: 'Debit (withdrawal)' },
  { key: 'credit', label: 'Credit (deposit)' },
  { key: 'amount', label: 'Single amount column' },
  { key: 'drCr', label: 'Dr/Cr indicator' },
  { key: 'balance', label: 'Balance' },
  { key: 'valueDate', label: 'Value date' },
  { key: 'ref', label: 'Reference / cheque no.' },
];

/** Spreadsheet column letters: 0 → A, 25 → Z, 26 → AA. */
function letters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    out = String.fromCharCode(65 + m) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function initial(statement: ItrStatementDto): ItrColumnMapping {
  const preview = statement.mappingPreview;
  return (
    statement.columnMapping ?? {
      sheet: preview?.sheet ?? preview?.sheets[0] ?? 'Sheet1',
      headerRow: 0,
      date: 0,
      valueDate: null,
      narration: 1,
      ref: null,
      debit: null,
      credit: null,
      amount: null,
      drCr: null,
      balance: null,
    }
  );
}

export function MappingEditor({ statement, pending, onSubmit }: { statement: ItrStatementDto; pending: boolean; onSubmit: (mapping: ItrColumnMapping) => void }) {
  const [mapping, setMapping] = useState<ItrColumnMapping>(() => initial(statement));
  const preview = statement.mappingPreview;
  const rows = preview?.rows ?? [];
  const width = Math.max(0, ...rows.map((r) => r.length));
  const header = rows[mapping.headerRow] ?? [];
  const columnName = (i: number) => `${letters(i)}${header[i] ? ` · ${header[i]}` : ''}`;
  const valid = mapping.amount !== null || mapping.debit !== null || mapping.credit !== null;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSubmit(mapping);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label>
          <span className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Sheet</span>
          <select value={mapping.sheet} onChange={(e) => setMapping({ ...mapping, sheet: e.target.value })} className={FINOBIX_SELECT_CLASS}>
            {(preview?.sheets.length ? preview.sheets : [mapping.sheet]).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">Header row (0 = first)</span>
          <input
            type="number"
            min={0}
            max={10000}
            value={mapping.headerRow}
            onChange={(e) => setMapping({ ...mapping, headerRow: Math.max(0, Number(e.target.value) || 0) })}
            className={FINOBIX_INPUT_CLASS}
          />
        </label>
        {COLUMNS.map((col) => (
          <label key={col.key}>
            <span className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
              {col.label}
              {col.required ? ' *' : ''}
            </span>
            <select
              value={mapping[col.key] ?? ''}
              onChange={(e) => setMapping({ ...mapping, [col.key]: e.target.value === '' ? null : Number(e.target.value) })}
              className={FINOBIX_SELECT_CLASS}
            >
              {col.required ? null : <option value="">— Not in file —</option>}
              {Array.from({ length: Math.max(width, 1) }, (_, i) => (
                <option key={i} value={i}>
                  {columnName(i)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {preview && preview.sheet !== mapping.sheet ? (
        <p className="text-xs text-[var(--color-ink-secondary)]">The preview below shows “{preview.sheet}”. Apply to load the other sheet.</p>
      ) : null}
      {!valid ? <p className="text-xs text-[var(--color-danger-text)]">Select an amount, debit or credit column.</p> : null}

      {rows.length ? (
        <div className="max-h-[320px] overflow-auto rounded-[10px] border border-[var(--color-border-faded)]">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-[var(--color-surface-subtle)]">
              <tr>
                <th className="px-2 py-1.5 text-left text-[var(--color-ink-soft)]">#</th>
                {Array.from({ length: width }, (_, i) => (
                  <th key={i} className="px-2 py-1.5 text-left font-semibold text-[var(--color-ink-secondary)]">
                    {letters(i)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r} className={`border-t border-[var(--color-border-faded)] ${r === mapping.headerRow ? 'bg-[#375390]/10 font-semibold' : ''}`}>
                  <td className="px-2 py-1 text-[var(--color-ink-soft)]">{r}</td>
                  {Array.from({ length: width }, (_, i) => (
                    <td key={i} className="max-w-[180px] truncate px-2 py-1 text-[var(--color-ink-primary)]">
                      {row[i] ?? ''}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <button type="submit" disabled={!valid || pending} className={FINOBIX_PRIMARY_BTN_CLASS}>
        {pending ? 'Applying…' : 'Apply mapping and parse'}
      </button>
    </form>
  );
}
