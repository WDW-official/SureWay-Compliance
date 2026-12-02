import test from 'node:test';
import assert from 'node:assert/strict';
import { lagosDayStart, orderViewFilters, retailOrders } from '../lib/admin-orders.ts';
import { releasedDocuments, type OrderDocument } from '../lib/document-release.ts';
import { staffPermissions } from '../lib/staff-permissions.ts';

test('retail overview uses Lagos dates, separates pending payments and checks paid records', () => {
  assert.equal(lagosDayStart('2026-12-01').toISOString(), '2026-11-30T23:00:00.000Z');
  assert.throws(() => lagosDayStart('2026-02-30'), /valid date/);
  assert.deepEqual(retailOrders.customerType, { $in: [null, 'b2c'] });
  assert.equal(orderViewFilters.awaitingPayment.status, 'payment_pending');
  assert.equal(orderViewFilters.paid.status, 'paid');
  assert.deepEqual(orderViewFilters.paid.paidAt, { $type: 'date' });
  assert.equal(orderViewFilters.cancelled.status, 'cancelled');
});

test('finance, QA, management and operations have distinct mutation permissions', () => {
  assert.ok(staffPermissions('finance').includes('refunds'));
  assert.ok(!staffPermissions('finance').includes('orders:write'));
  assert.ok(staffPermissions('qa').includes('documents:review'));
  assert.ok(!staffPermissions('qa').includes('documents:release'));
  assert.ok(staffPermissions('management').includes('documents:release'));
  assert.ok(!staffPermissions('management').includes('refunds'));
  assert.ok(staffPermissions('operations').includes('orders:write'));
  assert.ok(!staffPermissions('operations').includes('staff'));
  assert.ok(!staffPermissions('technical').includes('orders:read'));
});

test('customer document output requires separate QA approval and release to that recipient', () => {
  const email = 'customer@example.invalid';
  const raw = { publicId: 'synthetic', name: 'document.pdf', resourceType: 'raw', bytes: 30 };
  const approval = { id: 'review-1', state: 'approved', by: 'qa', at: new Date(), note: 'Checked' } as const;
  const release = { email, by: 'management', at: new Date() };
  const approved: OrderDocument = { ...raw, review: approval, release };
  assert.deepEqual(releasedDocuments([raw, { ...raw, review: approval }, { ...raw, release }, approved], email), [approved]);
  assert.deepEqual(
    releasedDocuments([approved, { ...approved, review: { ...approval, state: 'rejected' } }], 'other@example.invalid'),
    []
  );
});
