import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authorizeCorporateQuote, buildCorporateQuote, fleetHeaders, fleetReport, mergeFleet, parseFleetRows
} from '../lib/corporate-pilot';

const today = new Date('2026-12-06T00:00:00+01:00');

test('20 corporate fleet rows become one reviewed quotation and 20 queued vehicle work items', () => {
  const rows = Array.from({ length: 20 }, (_, index) => [
    'vehicle-' + index, 'LAG ' + (100 + index) + ' XY', 'Car', index < 10 ? '2026-12-01' : new Date('2026-12-18')
  ]);
  const fleet = parseFleetRows([fleetHeaders, ...rows]);
  assert.deepEqual(fleetReport(fleet, today).counts, { expired: 10, upcoming: 10, current: 0, unknown: 0 });

  const ids = fleet.map(row => row.id);
  const draft = buildCorporateQuote(fleet, [], ids, 1_000_000, 'quote', today);
  assert.equal(draft.totalKobo, 20_000_000);
  assert.throws(() => authorizeCorporateQuote(draft, fleet, 'CREDIT-20', 'staff', today), /must submit/);
  assert.throws(() => buildCorporateQuote(fleet, [draft], ids, 1_000_000, 'duplicate', today), /unreserved/);
  const submitted = { ...draft, state: 'submitted' as const };
  const changed = mergeFleet(fleet, [{ ...fleet[0], expiry: '2027-12-01' }]);
  assert.throws(() => authorizeCorporateQuote(submitted, changed, 'CREDIT-20', 'staff', today), /fleet changed/);
  const approved = authorizeCorporateQuote(submitted, fleet, 'CREDIT-20', 'staff', today);
  assert.equal(approved.state, 'authorized');
  assert.equal(approved.authorizedBy, 'staff');
  assert.deepEqual(approved.items.map(item => item.id), ids);
  assert.ok(approved.items.every(item => item.status === 'queued'));
});

test('import rejects conflicting identifiers, unrecognised headers and invalid dates', () => {
  const example = ['vehicle-1', 'LAG 100 XY', 'Car', '2026-12-06'];
  const fleet = parseFleetRows([fleetHeaders, example, ['vehicle-2', 'LAG 200 XY', 'SUV', null]]);
  assert.deepEqual(fleetReport(fleet, today).counts, { expired: 0, upcoming: 1, current: 0, unknown: 1 });
  assert.throws(() => parseFleetRows([fleetHeaders, example, ['new-id', 'LAG-100-XY', 'SUV', null]]), /repeats/);
  assert.throws(() => mergeFleet(fleet, [{ ...fleet[0], id: 'NEW-VEHICLE' }]), /belongs to another/);
  assert.throws(() => parseFleetRows([['Plate'], example]), /headers/);
  assert.throws(() => parseFleetRows([fleetHeaders, [...example.slice(0, 3), '2026-02-30']]), /valid Excel date/);
  assert.throws(() => buildCorporateQuote(fleet, [], ['VEHICLE-2'], 1_000_000, 'unknown', today), /known due/);
});
