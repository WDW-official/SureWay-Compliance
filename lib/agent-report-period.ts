import { z } from 'zod';
import { lagosDayStart } from './admin-orders';
import { HostedAgentError } from './openai-hosted-agent';

export const periodInput = z.union([
  z.strictObject({ kind: z.enum(['today', 'yesterday', 'last_7_days', 'last_30_days']) }),
  z.strictObject({ kind: z.literal('custom'), from: z.iso.date(), to: z.iso.date() })
]);
export type PeriodInput = z.infer<typeof periodInput>;
const day = 86400000;
const timeZone = 'Africa/Lagos';
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

function inferPeriod(question: string): PeriodInput | undefined {
  const found: PeriodInput[] = [];
  if (/\btoday\b/i.test(question)) found.push({ kind: 'today' });
  if (/\byesterday\b/i.test(question)) found.push({ kind: 'yesterday' });
  if (/\b(?:7|seven)[\s-]+days?\b/i.test(question)) found.push({ kind: 'last_7_days' });
  if (/\b(?:30|thirty)[\s-]+days?\b/i.test(question)) found.push({ kind: 'last_30_days' });
  const dates = question.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  if (dates.length === 1 || dates.length === 2) {
    found.push({ kind: 'custom', from: dates[0], to: dates[1] ?? dates[0] });
  }
  if (found.length > 1 || dates.length > 2 ||
      (!found.length && /\b(?:last|past|previous|this)\s+(?:\w+\s+)?(?:days?|weeks?|months?|years?)\b/i.test(question))) {
    throw new HostedAgentError('Select one reporting period or enter a custom range.', 400);
  }
  return found[0];
}

export function reportPeriod(question: string, selected?: PeriodInput, now = new Date()) {
  const parsed = periodInput.safeParse(selected ?? inferPeriod(question) ?? { kind: 'last_30_days' });
  if (!parsed.success) throw new HostedAgentError('Enter valid reporting dates.', 400);
  const period = parsed.data;
  const today = calendar.format(now);
  const midnight = lagosDayStart(today).getTime();
  const offset = period.kind === 'last_7_days' ? 6 : period.kind === 'last_30_days' ? 29 : period.kind === 'yesterday' ? 1 : 0;
  const from = period.kind === 'custom' ? period.from : calendar.format(midnight - offset * day);
  const to = period.kind === 'custom' ? period.to : period.kind === 'yesterday' ? from : today;
  if (from > to || to > today) throw new HostedAgentError('Use dates in order, ending no later than today in Lagos.', 400);
  const start = lagosDayStart(from);
  const end = new Date(Math.min(lagosDayStart(to).getTime() + day - 1, now.getTime()));
  return {
    createdAt: { $gte: start, $lte: end },
    metadata: { kind: period.kind, timeZone, from, to, start: start.toISOString(), through: end.toISOString(), generatedAt: now.toISOString() }
  };
}
