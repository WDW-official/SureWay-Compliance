import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePricing, servicesForVehicle } from '../lib/catalog.ts';

test('prices every document for each supported vehicle category', () => {
  const expected = [
    ['vehicle-licence', [4000, 5000, 8000], 3500],
    ['roadworthiness', [10000, 12000, 18000], 3500],
    ['proof-of-ownership', [2500, 2500, 2500], 2500],
    ['hackney', [10000, 10000, 10000], 3500],
    ['tint', [35000, 35000, 35000], 5000],
    ['cmr', [12000, 12000, 12000], 3500],
    ['speed-limiter', [18000, 18000, 18000], 3500]
  ] as const;
  const vehicles = [['Car', 0], ['SUV', 1], ['Pickup', 2], ['Bus/Van', 2]] as const;
  for (const [vehicle, priceIndex] of vehicles) {
    const catalog = servicesForVehicle(vehicle);
    const hasHeavyDuty = vehicle === 'Bus/Van';
    assert.equal(catalog.length, expected.length + Number(hasHeavyDuty));
    for (const [id, fees, charge] of expected) {
      const [item] = calculatePricing([id], 'collection', vehicle).items;
      assert.equal(item.fee, fees[priceIndex], `${vehicle}: ${id} fee`);
      assert.equal(item.charge, charge, `${vehicle}: ${id} service charge`);
    }
    if (hasHeavyDuty) {
      const [item] = calculatePricing(['heavy-duty-permit'], 'collection', vehicle).items;
      assert.equal(item.fee, 15000);
      assert.equal(item.charge, 3000);
    } else {
      assert.throws(() => calculatePricing(['heavy-duty-permit'], 'collection', vehicle), /Unknown service/);
    }
  }
  assert.deepEqual(servicesForVehicle('Other / not sure'), []);
  assert.throws(() => calculatePricing(['vehicle-licence'], 'delivery', 'Other / not sure'), /vehicle category/);
});

test('collection removes delivery and switching vehicle changes the selected item price', () => {
  assert.equal(calculatePricing(['vehicle-licence'], 'delivery', 'Car').total, 12762.5);
  assert.equal(calculatePricing(['vehicle-licence'], 'collection', 'Car').total, 7762.5);
  assert.equal(calculatePricing(['vehicle-licence'], 'collection', 'SUV').total, 8762.5);
  assert.equal(calculatePricing(['vehicle-licence'], 'collection', 'Bus/Van').total, 11762.5);
});

test('an empty order incurs no delivery charge and duplicate IDs do not inflate the total', () => {
  assert.equal(calculatePricing([], 'delivery').total, 0);
  assert.equal(calculatePricing(['vehicle-licence', 'vehicle-licence'], 'delivery').total, 12762.5);
  assert.throws(() => calculatePricing(['client-invented-price'], 'delivery'), /Unknown/);
});

test('private insurance incurs service VAT only on the charge and no delivery by itself', () => {
  for (const vehicle of ['Car', 'SUV', 'Bus/Van'] as const) {
    const quote = calculatePricing([], 'delivery', vehicle, { kind: 'third-party' }, 'Private');
    assert.equal(quote.premium, 15000);
    assert.equal(quote.insuranceCharge, 3500);
    assert.equal(quote.vat, 262.5);
    assert.equal(quote.shipping, 0);
    assert.equal(quote.total, 18762.5);
  }
  const cover = { kind: 'comprehensive', vehicleValue: 10_000_000 } as const;
  assert.equal(calculatePricing([], 'delivery', 'Car', cover).total, 503762.5);
  const combined = calculatePricing(['vehicle-licence', 'tint'], 'collection', 'Car', cover);
  assert.equal(combined.premium, 500000);
  assert.equal(combined.vat, 900);
  assert.equal(combined.total, 551900);
  assert.equal(calculatePricing([], 'collection', 'Car', { kind: 'comprehensive', vehicleValue: 100.10 }).premium, 5.01);
  assert.throws(() => calculatePricing([], 'collection', 'Car', { kind: 'comprehensive', vehicleValue: 0 }), /vehicle value/);
});

test('commercial fees and service charges match each category', () => {
  const cases = [
    ['Car', 4000, 10500], ['SUV', 5000, 12500], ['Truck', 8000, 20000],
    ['Bus/Van', 8000, 20000], ['Pickup', 8000, 20000]
  ] as const;
  for (const [vehicle, licence, rwc] of cases) {
    const ids = ['vehicle-licence', 'roadworthiness', 'proof-of-ownership', 'cmr', 'tint', 'speed-limiter', 'hackney'];
    const quote = calculatePricing(ids, 'collection', vehicle, { kind: 'third-party' }, 'Commercial');
    assert.deepEqual(quote.items.map(item => item.fee), [licence, rwc, 2500, 12000, 40000, 20000, 10000]);
    assert.deepEqual(quote.items.map(item => item.charge), [3500, 3500, 2500, 3500, 5000, 3500, 3500]);
    assert.equal(quote.premium, 20000);
    assert.equal(quote.insuranceCharge, 3500);
    assert.equal(quote.charges, 28500);
    assert.equal(quote.vat, 2137.5);
    const cover = { kind: 'comprehensive', vehicleValue: 10_000_000 } as const;
    assert.equal(calculatePricing([], 'delivery', vehicle, cover, 'Commercial').total, 503762.5);
  }
});

test('private trucks have no online pricing, including insurance alone', () => {
  assert.deepEqual(servicesForVehicle('Truck', 'Private'), []);
  assert.throws(() => calculatePricing(['vehicle-licence'], 'collection', 'Truck'), /vehicle category/);
  assert.throws(() => calculatePricing([], 'collection', 'Truck', { kind: 'third-party' }, 'Private'), /vehicle category/);
});
