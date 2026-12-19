import test from 'node:test';
import assert from 'node:assert/strict';
import { orderSchema, enquirySchema } from '../lib/validation';
const order = {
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
  const permitOrder = { ...order, services: ['heavy-duty-permit'], quotedTotalKobo: 1822500 };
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

const licence = { token: 'example-licence', documentType: 'vehicle-licence' };
const poc = { token: 'example-poc', documentType: 'proof-of-ownership' };

test('each renewal requires a vehicle licence and vehicle confirmation', () => {
  for (const id of ['cmr', 'tint', 'speed-limiter']) {
    const base = { ...order, services: [id], documentsBelongToVehicle: true };
    const renewal = { ...base, requests: { [id]: 'renewal' } };
    assert.equal(orderSchema.safeParse({ ...base, uploads: [licence] }).success, false);
    for (const uploads of [[], [poc], [{ ...licence, documentType: 'other', serviceId: id }]]) {
      const result = orderSchema.safeParse({ ...renewal, uploads });
      assert.equal(result.success, false);
      assert.match(result.error!.issues[0].message, /vehicle licence/i);
    }
    assert.equal(orderSchema.safeParse({ ...renewal, uploads: [licence], documentsBelongToVehicle: false }).success, false);
    assert.equal(orderSchema.safeParse({ ...renewal, uploads: [licence] }).success, true);
    const application = { ...base, requests: { [id]: 'new' } };
    assert.equal(orderSchema.safeParse({ ...application, uploads: [poc] }).success, true);
    assert.equal(orderSchema.safeParse({ ...application, uploads: [licence] }).success, id === 'speed-limiter');
    assert.equal(orderSchema.safeParse({ ...application, documentsBelongToVehicle: false }).success, id === 'speed-limiter');
  }
});

test('renewals share a licence and mixed applications require both documents', () => {
  const base = { ...order, services: ['cmr', 'tint', 'speed-limiter'], documentsBelongToVehicle: true };
  const requests = { cmr: 'renewal', tint: 'renewal', 'speed-limiter': 'renewal' };
  assert.equal(orderSchema.safeParse({ ...base, requests, uploads: [licence] }).success, true);
  const mixed = { ...base, requests: { ...requests, cmr: 'new' } };
  assert.equal(orderSchema.safeParse({ ...mixed, uploads: [licence] }).success, false);
  assert.equal(orderSchema.safeParse({ ...mixed, uploads: [poc] }).success, false);
  assert.equal(orderSchema.safeParse({ ...mixed, uploads: [licence, poc] }).success, true);
});

test('optional supporting uploads can be attached only to services in the order', () => {
  const file = { token: 'supporting-file', documentType: 'other' };
  assert.equal(orderSchema.parse({ ...order, uploads: [{ ...file, serviceId: 'vehicle-licence' }] }).uploads[0]?.serviceId, 'vehicle-licence');
  assert.equal(orderSchema.safeParse({ ...order, uploads: [{ ...file, serviceId: 'roadworthiness' }] }).success, false);
  assert.equal(orderSchema.safeParse({ ...order, uploads: [file] }).success, true);
});

test('allows insurance alone and rejects invalid values or unpriced vehicles', () => {
  const base = { ...order, services: [], delivery: 'delivery', insurance: { kind: 'third-party' } };
  assert.equal(orderSchema.safeParse(base).success, true);
  assert.equal(orderSchema.safeParse({ ...base, vehicleType: 'Other / not sure' }).success, false);
  for (const vehicleValue of [0, -10, 0.01, 20.001, Number.POSITIVE_INFINITY]) {
    assert.equal(orderSchema.safeParse({ ...base, insurance: { kind: 'comprehensive', vehicleValue } }).success, false);
  }
  assert.equal(orderSchema.safeParse({ ...base, insurance: { kind: 'comprehensive', vehicleValue: 10_000_000 } }).success, true);
});

test('truck orders require commercial use for documents and standalone insurance', () => {
  for (const data of [order, { ...order, services: [], insurance: { kind: 'third-party' } }]) {
    const truck = { ...data, vehicleType: 'Truck' };
    assert.equal(orderSchema.safeParse(truck).success, false);
    assert.equal(orderSchema.safeParse({ ...truck, vehicleUse: 'Private' }).success, false);
    assert.equal(orderSchema.safeParse({ ...truck, vehicleUse: 'Commercial' }).success, true);
  }
});
