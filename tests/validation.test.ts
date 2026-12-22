import test from 'node:test';
import assert from 'node:assert/strict';
import { orderSchema, enquirySchema } from '../lib/validation';
const licence = { token: 'example-licence', documentType: 'vehicle-licence' };
const order = {
  colour: 'Blue', uploads: [licence], documentsBelongToVehicle: true,
  name: 'Ada Okafor',
  email: 'ADA@example.com',
  phone: '+2348012345678',
  services: ['vehicle-licence'],
  vehicleType: 'Car',
  make: 'Toyota Corolla',
  plate: 'AAA 123 AB',
  delivery: 'collection',
  channel: 'both',
  consent: true,
  quotedTotalKobo: 776250
};
test('normalizes customer emails for order lookup', () => {
  assert.equal(orderSchema.parse(order).email, 'ada@example.com');
});
test('delivery requires an address; empty services and missing consent are rejected', () => {
  assert.equal(orderSchema.safeParse({
    ...order,
    delivery: 'delivery',
    address: ''
  }).success, false);
  assert.equal(orderSchema.safeParse({
    ...order,
    services: []
  }).success, false);
  assert.equal(orderSchema.safeParse({
    ...order,
    consent: false
  }).success, false);
});
test('order validation restricts the Heavy Duty Permit to buses, trucks and vans', () => {
  const permitOrder = { ...order, uploads: [], services: ['heavy-duty-permit'], quotedTotalKobo: 1822500 };
  for (const vehicleType of ['Car', 'SUV', 'Pickup', 'Bus/Van', 'Truck']) {
    const result = orderSchema.safeParse({ ...permitOrder, vehicleType, vehicleUse: 'Commercial' });
    assert.equal(result.success, vehicleType === 'Bus/Van' || vehicleType === 'Truck', vehicleType);
  }
});
test('fleet enquiries require a company and positive vehicle count', () => {
  const lead = {
    name: order.name,
    email: order.email,
    phone: order.phone,
    kind: 'fleet',
    consent: true
  };
  assert.equal(enquirySchema.safeParse(lead).success, false);
  assert.equal(enquirySchema.safeParse({
    ...lead,
    company: 'Unilever',
    fleetSize: 30
  }).success, true);
  assert.equal(enquirySchema.safeParse({
    ...lead,
    company: 'Unilever',
    fleetSize: 0
  }).success, false);
});

test('each listed document requires a shared licence, colour and confirmation', () => {
  for (const id of ['vehicle-licence', 'roadworthiness', 'proof-of-ownership', 'hackney', 'tint', 'cmr', 'speed-limiter']) {
    const permit = ['tint', 'cmr', 'speed-limiter'].includes(id);
    const base = { ...order, services: [id], requests: permit ? { [id]: 'new' } : {} };
    assert.equal(orderSchema.safeParse(base).success, true, id);
    if (permit) assert.equal(orderSchema.safeParse({ ...base, requests: {} }).success, false);
    for (const change of [{ colour: ' ' }, { uploads: [] }, { documentsBelongToVehicle: false },
      { uploads: [{ ...licence, documentType: 'other' }] }, { uploads: [{ ...licence, documentType: 'proof-of-ownership' }] }]) {
      assert.equal(orderSchema.safeParse({ ...base, ...change }).success, false, id);
    }
  }
});

test('mixed renewals require distinct matching certificates and one licence', () => {
  for (const kind of ['third-party', 'comprehensive']) {
    const insurance = { kind, vehicleValue: 1000000 };
    const certificate = { token: 'policy', documentType: 'previous-' + kind };
    const speed = { token: 'speed', documentType: 'previous-speed-limiter' };
    const base = { ...order, services: ['tint','cmr','speed-limiter'], insurance,
      requests: { tint: 'renewal', cmr: 'new', 'speed-limiter': 'renewal', insurance: 'renewal' } };
    assert.equal(orderSchema.safeParse({ ...base, uploads: [licence, certificate, speed] }).success, true);
    for (const uploads of [[licence], [licence, speed], [licence, certificate], [certificate, speed],
      [licence, speed, { ...certificate, token: speed.token }], [licence, speed, { ...certificate, documentType: 'other' }]]) {
      assert.equal(orderSchema.safeParse({ ...base, uploads }).success, false);
    }
    const standalone = { ...base, services: [], requests: { insurance: 'renewal' } };
    assert.equal(orderSchema.safeParse({ ...standalone, uploads: [licence, certificate] }).success, true);
    assert.equal(orderSchema.safeParse({ ...standalone, uploads: [licence] }).success, false);
    assert.equal(orderSchema.safeParse({ ...standalone, requests: {} }).success, false);
    assert.equal(orderSchema.safeParse({ ...standalone, requests: { insurance: 'new' }, uploads: [] }).success, false);
  }
});

test('optional supporting uploads can be attached only to services in the order', () => {
  const file = { token: 'supporting-file', documentType: 'other' };
  assert.equal(orderSchema.parse({ ...order, uploads: [{ ...file, serviceId: 'vehicle-licence' }, licence] }).uploads[0]?.serviceId, 'vehicle-licence');
  assert.equal(orderSchema.safeParse({ ...order, uploads: [{ ...file, serviceId: 'roadworthiness' }, licence] }).success, false);
  assert.equal(orderSchema.safeParse({ ...order, uploads: [file, licence] }).success, true);
});

test('allows insurance alone and rejects invalid values or unpriced vehicles', () => {
  const base = { ...order, services: [], requests: { insurance: 'new' }, delivery: 'delivery', insurance: { kind: 'third-party' } };
  assert.equal(orderSchema.safeParse(base).success, true);
  assert.equal(orderSchema.safeParse({ ...base, vehicleType: 'Other / not sure' }).success, false);
  for (const vehicleValue of [0, -10, 0.01, 20.001, Number.POSITIVE_INFINITY]) {
    assert.equal(orderSchema.safeParse({ ...base, insurance: { kind: 'comprehensive', vehicleValue } }).success, false);
  }
  assert.equal(orderSchema.safeParse({ ...base, insurance: { kind: 'comprehensive', vehicleValue: 10_000_000 } }).success, true);
});

test('truck orders require commercial use for documents and standalone insurance', () => {
  for (const data of [order, { ...order, services: [], requests: { insurance: 'new' }, insurance: { kind: 'third-party' } }]) {
    const truck = { ...data, vehicleType: 'Truck' };
    assert.equal(orderSchema.safeParse(truck).success, false);
    assert.equal(orderSchema.safeParse({ ...truck, vehicleUse: 'Private' }).success, false);
    assert.equal(orderSchema.safeParse({ ...truck, vehicleUse: 'Commercial' }).success, true);
  }
});
