import assert from 'node:assert/strict';
import test from 'node:test';
import { accessibleRegisters, normalizeSheetDate, projectRegister, readRegisterConfig, registerQuery, summarizeRegister } from '../lib/corporate-register';
import { staffPermissions, type StaffRole, type StaffSession } from '../lib/staff-permissions';

const fixture = {
  clientId: 'client-a', name: 'Test client', staffIds: ['assigned-staff'], spreadsheetId: 'fixture_a', sheetId: 42, headerRow: 3,
  columns: { vehicleId: 'V', documentId: 'D', documentType: 'T', expiry: 'E', plate: 'P', location: 'L' },
  dateOrder: 'DMY',
  versions: { mode: 'status-column', header: 'S', values: { Active: 'current', Archived: 'superseded', Permanent: 'no-expiry' } }
};
const [register] = readRegisterConfig(JSON.stringify([fixture]));
const headers = ['V', 'D', 'T', 'E', 'P', 'L', 'S'];
const now = new Date('2026-12-01T23:30:00Z');

function staff(id: string, role: StaffRole = 'operations', bootstrap = false): StaffSession {
  return { id, name: 'Test user', role, bootstrap, permissions: staffPermissions(role) };
}

test('a register requires explicit worksheet headers and stays scoped by corporate client', () => {
  const registers = readRegisterConfig(JSON.stringify([fixture, { ...fixture, spreadsheetId: 'fixture_b', clientId: 'client-b', staffIds: [] }]));
  assert.deepEqual(accessibleRegisters(registers, staff('assigned-staff')).map(value => value.clientId), ['client-a']);
  assert.equal(accessibleRegisters(registers, staff('another-staff')).length, 0);
  assert.equal(accessibleRegisters(registers, staff('assigned-staff', 'technical')).length, 0);
  assert.equal(accessibleRegisters(registers, staff('initial-super-admin', 'super-admin')).length, 2);
  assert.equal(accessibleRegisters(registers, staff('setup', 'super-admin', true)).length, 0);
  assert.throws(() => readRegisterConfig(JSON.stringify([fixture, { ...fixture, clientId: 'client-b' }])), /configuration is invalid/);
  assert.throws(() => projectRegister(register, [['V', 'V', 'D', 'T', 'E', 'S', 'P', 'L']]), /missing or repeated/);
  assert.throws(() => projectRegister(register, [['unknown']]), /missing or repeated/);
});

test('expiry parsing uses explicit date order and accepts a Google Sheets date serial', () => {
  assert.deepEqual(normalizeSheetDate(46358.5), { date: '2026-12-02', invalid: false });
  assert.deepEqual(normalizeSheetDate('05/12/2026', 'DMY'), { date: '2026-12-05', invalid: false });
  assert.deepEqual(normalizeSheetDate('05/12/2026', 'MDY'), { date: '2026-05-12', invalid: false });
  assert.deepEqual(normalizeSheetDate('05/12/2026'), { date: null, invalid: true });
  assert.deepEqual(normalizeSheetDate('2026-02-30'), { date: null, invalid: true });
  assert.deepEqual(normalizeSheetDate(true), { date: null, invalid: true });
  assert.deepEqual(normalizeSheetDate(' '), { date: null, invalid: false });
});

test('reconciles exact duplicates, conflicting versions, missing IDs and unknown expiry', () => {
  const valid = ['v1', 'd1', 'Licence', '02/12/2026', 'AAA123AB', 'Island', 'Active'];
  const snapshot = projectRegister(register, [headers,
    valid, valid,
    ['v1', 'historical', 'Licence', '30/11/2025', '', '', 'Archived'],
    ['v1', 'd2', 'Roadworthiness', '', '', 'Mainland', 'Active'],
    ['v2', 'd3', 'Licence', 'invalid', '', 'Island', 'Active'],
    ['v3', 'd4', 'Licence', '2026-12-01', '', 'Island', 'Active'],
    ['v3', 'd5', 'licence', '2027-01-01', '', 'Island', 'Active'],
    ['v4', 'd6', 'Licence', '2026-12-01', '', '', 'Unmapped'],
    ['v4', 'd6', 'Licence', '2026-12-01', '', '', 'Active'],
    ['v5', '', 'Licence', '2026-12-01', '', '', 'Active'],
    ['v6', 'd7', 'Licence', '2026-12-01', '', '', 'Permanent'],
    ['v7', 'd8', 'Licence', '2026-12-01', '', '', 'Active'],
    ['v7', 'd8', 'Licence', '2026-12-01', '', 'Different location', 'Active'],
    []
  ]);
  assert.deepEqual(snapshot.rows.map(row => [row.documentId, row.sourceRow]), [['d1', 4], ['d2', 7], ['d3', 8]]);
  assert.equal(snapshot.issueCount, 9);
  const report = summarizeRegister(snapshot, registerQuery.parse({ band: 'unknown', location: 'Island' }), now);
  assert.deepEqual(report.counts, { vehicles: 2, documents: 2, upcoming: 1, expired: 0, unknown: 1 });
  assert.deepEqual(report.rows.map(row => row.documentId), ['d3']);
  assert.deepEqual(report.locations, ['Island', 'Mainland']);
});

test('filters Lagos expiry, IDs and location and paginates without changing totals', () => {
  const dates = ['2026-12-01', '2026-12-02', '2027-01-01', '2027-01-02'];
  const values = Array.from({ length: 30 }, (_, index) =>
    ['vehicle-' + index, 'document-' + index, 'Licence', dates[index % dates.length], '', 'Island', 'Active']);
  const snapshot = projectRegister(register, [headers, ...values]);
  const report = summarizeRegister(snapshot, registerQuery.parse({ page: 2 }), now);
  assert.equal(report.page, 2);
  assert.equal(report.total, 30);
  assert.equal(report.rows.length, 5);
  assert.deepEqual(report.counts, { vehicles: 30, documents: 30, upcoming: 15, expired: 8, unknown: 0 });
  const matches = summarizeRegister(snapshot, registerQuery.parse({ from: '2026-12-02', to: '2027-01-01', band: 'upcoming', q: 'vehicle-1' }), now);
  assert.equal(matches.total, 6);
  for (const row of matches.rows) assert.ok(row.daysRemaining === 0 || row.daysRemaining === 30);
});
