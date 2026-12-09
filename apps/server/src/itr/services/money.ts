import type { ItrBillFields } from '@finobix/contracts';
import type { ForeignAmount } from '../../finance/models.js';
import type { ExpenseExtraction } from '../extraction.types.js';
import { normalizeIsoDate } from './expense-validation.js';

/** Parse the decimal representation before rounding to avoid float multiplication at half cents. */
export function minorUnits(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) throw new RangeError('Invalid monetary value');
  const converted = minorUnitsIfSafe(value, decimals);
  if (converted === undefined) throw new RangeError('Monetary value is outside the supported range');
  return converted;
}

export function minorUnitsIfSafe(value: number, decimals = 2): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  const [mantissa, exponent = '0'] = Math.abs(value).toString().split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  const digits = integer + fraction;
  const split = integer.length + Number(exponent) + decimals;
  const kept = split > 0 ? digits.padEnd(split, '0').slice(0, split) : '0';
  const round = split >= 0 && Number(digits[split] ?? '0') >= 5;
  const converted = (Number(kept) + Number(round)) * Math.sign(value);
  return Number.isSafeInteger(converted) ? converted || 0 : undefined;
}

export function foreignMinor(currency: string, amount: number): ForeignAmount {
  const decimals = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return { currency, decimals, amountMinor: minorUnits(amount, decimals) };
}

export function storedFields(value: ExpenseExtraction): ItrBillFields {
  if (!/^[A-Z]{3}$/.test(value.currency)) throw new RangeError('Invalid currency');
  const paise = (amount: number | null) => amount === null || value.currency !== 'INR' ? null : minorUnits(amount);
  return {
    documentType: value.documentType, title: value.title.slice(0, 200),
    description: value.description.slice(0, 2000), purpose: value.purpose.slice(0, 2000), vendorName: value.vendorName.slice(0, 300),
    vendorGstin: value.vendorGstin?.slice(0, 500) ?? null, invoiceNumber: value.invoiceNumber?.slice(0, 500) ?? null,
    invoiceDate: normalizeIsoDate(value.invoiceDate) ?? null, paymentMethod: value.paymentMethod?.slice(0, 500) ?? null,
    itrSection: value.itrSection,
    subtotalPaise: paise(value.subtotal), cgstPaise: paise(value.cgst), sgstPaise: paise(value.sgst),
    igstPaise: paise(value.igst), taxTotalPaise: paise(value.taxTotal), totalPaise: paise(value.total),
    foreignAmount: value.currency === 'INR' || value.total === null ? null : foreignMinor(value.currency, value.total),
    lineItems: value.lineItems.slice(0, 200).map((row) => ({ description: row.description.slice(0, 500), amountPaise: paise(row.amount) })),
  };
}

export function formatPaise(paise: number | null | undefined): string {
  if (paise == null) return '';
  const absolute = Math.abs(paise);
  return `${paise < 0 ? '-' : ''}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, '0')}`;
}
