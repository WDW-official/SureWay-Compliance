import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoClient, type Document } from 'mongodb';
import { POST as requestCorrection } from '../app/api/admin/orders/correction/route';
import { POST as correct } from '../app/api/orders/correction/route';
import { hash } from '../lib/server';
import { uploadToken } from '../lib/files';

const origin = 'http://localhost';
function request(body: object) {
  return new Request(origin, { method: 'POST', headers: { origin }, body: JSON.stringify(body) });
}

test('requesting a correction requires a staff session', async () => {
  const response = await requestCorrection(request({ reference: 'fixture', note: 'Replace licence' }));
  assert.equal(response.status, 401);
});

test('correction link is scoped, expires, preserves payment and is consumed atomically', async t => {
  process.env.MONGODB_URI = 'mongodb://localhost:27017/fixture';
  process.env.ADMIN_SESSION_SECRET = 'test-only-fixture-secret'.repeat(2);
  const access = { reference: 'SW-FIXTURE', token: 'a'.repeat(48) };
  let tokenHash: string | undefined = hash(access.token);
  let expires = Date.now() + 60000;
  const fields = { name: 'Test User', make: 'Toyota Corolla', plate: 'TEST123', phone: '08012345678', colour: 'Blue', address: '' };
  const matches = (query: Document) => query.reference === access.reference && tokenHash &&
    query['correction.tokenHash'] === tokenHash && query['correction.expiresAt'].$gt.getTime() < expires &&
    query['correction.state'] === 'requested' && query.documentsCreatedAt === null;
  const collection = {
    createIndex: async () => 'fixture',
    findOneAndUpdate: async () => ({ count: 1 }),
    findOne: async (query: Document) => matches(query) ? {
      ...fields, _id: 'order', fulfillmentRevision: 5, services: ['vehicle-licence'], requests: {},
      correction: { note: 'Please replace licence.' }, permitEvidenceVersion: 4,
      uploads: [{ documentType: 'vehicle-licence', publicId: 'old.jpg' }]
    } : null,
    updateOne: async (query: Document, update: Document) => {
      assert.ok(matches(query));
      assert.equal(query.fulfillmentRevision, 5);
      assert.equal(update.$set.uploads[0].publicId, 'new.jpg');
      for (const key of ['pricing', 'total', 'reference', 'email', 'status', 'services']) assert.ok(!(key in update.$set));
      assert.equal(update.$set['correction.state'], 'submitted');
      assert.ok('correction.tokenHash' in update.$unset);
      tokenHash = undefined;
      return { modifiedCount: 1 };
    }
  };
  t.mock.method(MongoClient.prototype, 'connect', async () => ({ db: () => ({ collection: () => collection }) }));
  const view = { ...access, action: 'view' };
  assert.equal((await correct(request({ ...view, token: 'b'.repeat(48) }))).status, 410);
  assert.equal((await correct(request({ ...view, reference: 'another' }))).status, 410);
  expires = 0;
  assert.equal((await correct(request(view))).status, 410);
  expires = Date.now() + 60000;
  const details = await (await correct(request(view))).json();
  assert.deepEqual(details.kinds, ['vehicle-licence']);
  assert.ok(!('uploads' in details));
  const token = uploadToken({ publicId: 'new.jpg', resourceType: 'raw', name: 'licence.jpg', bytes: 100 });
  const save = { ...access, ...fields, action: 'save', confirmed: true, replacements: [{ documentType: 'vehicle-licence', token }] };
  assert.equal((await correct(request({ ...save, total: 1 }))).status, 400);
  assert.equal((await correct(request({ ...save, replacements: [{ documentType: 'other', token }] }))).status, 400);
  assert.equal((await correct(request(save))).status, 200);
  assert.equal((await correct(request(save))).status, 410);
});
