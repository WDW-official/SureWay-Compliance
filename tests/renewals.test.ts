import test from 'node:test';
import assert from 'node:assert/strict';
import { lagosCalendarDate, renewalDateFilters, renewalDays, renewalStatus } from '../lib/renewals.ts';

test('expiry uses Lagos calendar dates and the specified status boundaries', () => {
  const today = lagosCalendarDate(new Date('2026-12-02T23:30:00.000Z'));
  assert.equal(today, '2026-12-03');
  for (const [expiry, days, tone] of [
    ['2026-12-02', -1, 'danger'], ['2026-12-03', 0, 'warning'],
    ['2027-01-02', 30, 'warning'], ['2027-01-03', 31, 'success'], [null, null, 'neutral']
  ] as const) {
    assert.equal(renewalDays(today, expiry), days);
    assert.equal(renewalStatus(days).tone, tone);
  }
  assert.throws(() => renewalDays(today, '2026-02-30'), /valid date/);
});

test('renewal bands include both endpoints without overlapping', () => {
  const filters = renewalDateFilters('2026-12-03');
  assert.deepEqual(filters.upcoming.expiryDate, { $gte: '2026-12-03', $lte: '2027-01-02', $type: 'string' });
  assert.deepEqual(filters['0-7'].expiryDate, { $gte: '2026-12-03', $lte: '2026-12-10', $type: 'string' });
  assert.deepEqual(filters['8-14'].expiryDate, { $gte: '2026-12-11', $lte: '2026-12-17', $type: 'string' });
  assert.deepEqual(filters['15-30'].expiryDate, { $gte: '2026-12-18', $lte: '2027-01-02', $type: 'string' });
  assert.equal(filters['31-60'].expiryDate.$gte, '2027-01-03');
  assert.deepEqual(filters.unknown, { expiryDate: null });
});
