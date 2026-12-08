import type { ItrBillDto } from '@finobix/contracts';
import { Pill, type Tone } from '../../components/itr/ItrUi';
import { billStatusLabel, formatForeign } from '../../lib/itr';
import { formatPaise } from '../../lib/money';

const STATUS_TONE: Record<ItrBillDto['status'], Tone> = {
  candidate: 'info',
  processing: 'info',
  extracted: 'info',
  needs_review: 'warning',
  needs_password: 'warning',
  approved: 'positive',
  rejected: 'neutral',
  error: 'danger',
};

export function BillStatusPill({ status }: { status: ItrBillDto['status'] }) {
  return <Pill tone={STATUS_TONE[status]}>{billStatusLabel(status)}</Pill>;
}

export function billAmount(bill: ItrBillDto): string {
  if (bill.fields?.totalPaise != null) return formatPaise(bill.fields.totalPaise);
  if (bill.fields?.foreignAmount) return formatForeign(bill.fields.foreignAmount);
  return '—';
}
