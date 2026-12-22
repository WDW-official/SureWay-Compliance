import assert from 'node:assert/strict';
import test from 'node:test';
import type { Db, Document } from 'mongodb';
import { POST as approve } from '../app/api/admin/orders/verification/route';
import { GET as list, POST as register } from '../app/api/admin/vendors/route';
import { saveVerification, eligibleForApproval, mayFulfil, resolveAssignments, reviewAction, vendorSchema, verificationReport } from '../lib/order-verification';
import { staffPermissions, staffRoles } from '../lib/staff-permissions';
import { buildOrderReviewDetails } from '../lib/b2c-agent-pilot';

const order = {
  reference: 'SW-FIXTURE', status: 'paid', paidAt: new Date(), paystackTransactionId: '42', total: 100000,
  services: ['speed-limiter'], requests: { 'speed-limiter': 'renewal', insurance: 'renewal' },
  insurance: { kind: 'comprehensive', vehicleValue: 1000000 }, pricing: { premium: 50000 },
  documentsBelongToVehicle: true, permitEvidenceVersion: 4, make: 'Test make', colour: 'Red', plate: 'XYZ123',
  paymentMode: 'live', aiDocumentReviewConsent: true, reviewConsentVersion: 2,
  uploads: ['vehicle-licence','previous-speed-limiter','previous-comprehensive'].map(documentType => ({ documentType, publicId: documentType + '.jpg' }))
};
const report = verificationReport(order);
const checks = Object.fromEntries(report.checks.map(key => [key, 'match']));
const aiReview = { evidenceHash: report.fingerprint, assessment: { findings: 'metadata_complete', checks } };
const vendor = { id: 'a'.repeat(48), name: 'Vendor A', contact: 'Test Contact', email: 'test@example.com', whatsapp: '+2348000000000',
  services: ['speed-limiter'], turnaroundDays: 2, revision: 1, active: true };
const vendors = [vendor, { ...vendor, id: 'b'.repeat(48), name: 'Vendor B', services: ['comprehensive'] }];
const assignments = vendors.map(v => ({ vendorId: v.id, revision: v.revision, service: v.services[0] }));

test('verification distinguishes complete metadata from actual, consented file checks', () => {
  assert.equal(report.outcome, 'Manual review required');
  assert.deepEqual(report.checks, ['readability','plate','make','colour','insurance','speed','value']);
  assert.equal(verificationReport({ ...order, aiReview }).outcome, 'Verified');
  for (const changes of [{ plate: 'CHANGED' }, { aiDocumentReviewConsent: false }, { paymentMode: 'test' },
    { uploads: order.uploads.map(file => ({ ...file, publicId: 'new-' + file.publicId })) }]) {
    assert.equal(verificationReport({ ...order, aiReview, ...changes }).outcome, 'Manual review required');
  }
  assert.equal(verificationReport({ ...order, uploads: order.uploads.slice(1) }).outcome, 'Correction required');
  for (const [flag, expected] of [['unreadable','Unreadable document'], ['mismatch','Correction required'], ['manual','Manual review required']]) {
    const assessment = { ...aiReview.assessment, checks: { ...checks, plate: flag } };
    assert.equal(verificationReport({ ...order, aiReview: { ...aiReview, assessment } }).outcome, expected);
  }
  assert.equal(buildOrderReviewDetails(order).vehicle?.plate, order.plate);
  assert.equal(buildOrderReviewDetails({ ...order, reviewConsentVersion: undefined }).vehicle, undefined);
});

test('vendors must cover the exact ordered services and remain active at the reviewed revision', () => {
  assert.deepEqual(resolveAssignments(report.services, assignments, vendors)?.map(item => item.vendorName), ['Vendor A','Vendor B']);
  assert.equal(resolveAssignments(report.services, assignments.slice(1), vendors), null);
  assert.equal(resolveAssignments(report.services, [assignments[0], assignments[0]], vendors), null);
  for (const change of [{ active: false }, { revision: 2 }, { services: ['cmr'] }]) {
    assert.equal(resolveAssignments(report.services, assignments, [{ ...vendor, ...change }, vendors[1]]), null);
  }
  const { id, revision, ...fields } = vendor;
  assert.ok(vendorSchema.safeParse(fields).success);
  for (const change of [{ whatsapp: '123' }, { services: [] }, { services: ['invented'] }, { turnaroundDays: 0 }]) {
    assert.equal(vendorSchema.safeParse({ ...fields, ...change }).success, false);
  }
});

test('staff approval must be current and cannot be supplied by agent results', async () => {
  const database = { collection: () => ({ find: () => ({ toArray: async () => vendors }) }) } as unknown as Db;
  const approved = { ...order, verification: { state: 'approved', assignments, fingerprint: report.fingerprint } };
  assert.equal(await mayFulfil(database, approved), true);
  assert.equal(await mayFulfil(database, { ...order, aiReview }), false);
  assert.equal(await mayFulfil(database, { ...approved, colour: 'Blue' }), false);
  assert.equal(await mayFulfil(database, { ...approved, verification: { state: 'held' } }), false);
  for (const change of [{ status: 'cancelled' }, { paidAt: null }, { paystackTransactionId: '' }, { correction: { state: 'requested' } },
    { refund: { status: 'pending' } }, { refund: { status: 'processed', amountKobo: order.total * 100 } }]) {
    assert.equal(eligibleForApproval({ ...approved, ...change }), false);
    assert.equal(await mayFulfil(database, { ...approved, ...change }), false);
  }
  const input = { reference: order.reference, action: 'approve', fingerprint: report.fingerprint, revision: 0, checked: report.checks,
    confirmed: true, assignments, note: 'Reviewed licence and both certificates' };
  assert.ok(reviewAction.safeParse(input).success);
  assert.equal(reviewAction.safeParse({ ...input, confirmed: false }).success, false);
  assert.equal(reviewAction.safeParse({ ...input, by: 'pretend-admin' }).success, false);
});

test('staff authentication and management permissions protect vendors and approvals', async () => {
  for (const permission of ['orders:approve','vendors:manage'] as const) {
    assert.deepEqual(staffRoles.filter(role => staffPermissions(role).includes(permission)), ['super-admin','management']);
  }
  const request = new Request('http://localhost', { method: 'POST', headers: { origin: 'http://localhost' } });
  assert.equal((await approve(request)).status, 401);
  assert.equal((await register(request)).status, 401);
  assert.equal((await list()).status, 401);
});

test('approval records the reviewer, blocks stale or incomplete actions, and a hold clears readiness', async () => {
  const management = { id: 'manager', name: 'Test Manager', role: 'management' as const, permissions: staffPermissions('management') };
  const operations = { ...management, id: 'ops', role: 'operations' as const, permissions: staffPermissions('operations') };
  const current: Document = { ...order, _id: 'fixture', fulfillmentRevision: 1 };
  const audit: Document[] = [];
  let vendorReads = 0;
  const database = { collection: (name: string) => name === 'vendors' ? {
    find: () => ({ toArray: async () => { vendorReads++; return vendors; } })
  } : {
    findOne: async () => current,
    updateOne: async (filter: Document, update: Document) => {
      assert.equal(filter.fulfillmentRevision, current.fulfillmentRevision);
      assert.equal(filter.documentsCreatedAt, null);
      assert.equal(filter['correction.state'].$ne, 'requested');
      Object.assign(current, update.$set);
      for (const key of Object.keys(update.$unset ?? {})) delete current[key];
      current.fulfillmentRevision += update.$inc.fulfillmentRevision;
      audit.push(update.$push.history);
      return { modifiedCount: 1 };
    }
  } } as unknown as Db;
  const approveInput = { action: 'approve' as const, assignments, checked: report.checks, note: 'Reviewed all files', confirmed: true as const,
    reference: order.reference, fingerprint: report.fingerprint, revision: 1 };
  await assert.rejects(saveVerification(database, operations, approveInput), /Forbidden/);
  for (const change of [{ checked: [] }, { note: '' }, { revision: 0 }, { fingerprint: 'wrong' }]) {
    assert.equal((await saveVerification(database, management, { ...approveInput, ...change })).status, 409);
  }
  current.aiReview = { ...aiReview, assessment: { ...aiReview.assessment, checks: { ...checks, plate: 'mismatch' } } };
  assert.equal((await saveVerification(database, management, approveInput)).status, 409);
  assert.equal(audit.length, 0);
  delete current.aiReview;
  assert.equal((await saveVerification(database, management, approveInput)).status, 200);
  assert.equal(vendorReads, 2);
  assert.equal(current.dispatch.state, 'ready');
  assert.equal(audit[0].by, management.id);
  assert.equal(audit[0].assignments.length, 2);
  assert.equal(audit[0].fingerprint, report.fingerprint);
  assert.ok(audit[0].at instanceof Date);
  assert.equal((await saveVerification(database, management, approveInput)).status, 409);
  const hold = { action: 'hold' as const, note: 'Recheck vendor', reference: order.reference, fingerprint: report.fingerprint, revision: 2 };
  assert.equal((await saveVerification(database, operations, hold)).status, 200);
  assert.equal(current.dispatch, undefined);
  assert.equal(current.verification.state, 'held');
  assert.equal(audit[1].action, 'order_held');
});
