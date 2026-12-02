import { lagosDayStart } from './admin-orders';

const day = 86400000;
export const renewalBands = {
  upcoming: 'Next 30 days',
  expired: 'Expired',
  '0-7': '0–7 days',
  '8-14': '8–14 days',
  '15-30': '15–30 days',
  '31-60': '31–60 days',
  unknown: 'Unknown expiry',
  all: 'All current documents'
} as const;
export type RenewalBand = keyof typeof renewalBands;
export type RenewalState = 'current' | 'superseded' | 'no-expiry';

export function lagosCalendarDate(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}

export function renewalDays(today: string, expiryDate: string | null) {
  return expiryDate === null ? null : (lagosDayStart(expiryDate).getTime() - lagosDayStart(today).getTime()) / day;
}

export function renewalStatus(days: number | null) {
  if (days === null) return { label: 'Unknown expiry', tone: 'neutral' };
  if (days < 0) return { label: 'Expired', tone: 'danger' };
  if (days <= 30) return { label: days === 0 ? 'Due today' : 'Upcoming', tone: 'warning' };
  return { label: 'Current', tone: 'success' };
}

export function renewalDateFilters(today: string) {
  const from = lagosDayStart(today).getTime() + 3600000;
  const date = (days: number) => new Date(from + days * day).toISOString().slice(0, 10);
  const range = (min: number, max: number) => ({ expiryDate: { $gte: date(min), $lte: date(max), $type: 'string' } });
  return {
    upcoming: range(0, 30),
    expired: { expiryDate: { $lt: today, $type: 'string' } },
    '0-7': range(0, 7),
    '8-14': range(8, 14),
    '15-30': range(15, 30),
    '31-60': range(31, 60),
    unknown: { expiryDate: null },
    all: {}
  } satisfies Record<RenewalBand, object>;
}
