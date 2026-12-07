import assert from 'node:assert/strict';
import test from 'node:test';
import { POST } from '../app/api/admin/agent/live/route';
import { confirmLiveOrderReview } from '../lib/openai-live-operations';
import { sign } from '../lib/server';

test('live agent questions and commands require staff authentication', async () => {
  const request = new Request('http://localhost/api/admin/agent/live', { method: 'POST', headers: { Origin: 'http://localhost' } });
  assert.equal((await POST(request)).status, 401);
});

test('confirming an eligible live review is bound to staff, order state and one queue request', async () => {
  const settings = { NODE_ENV: 'production', APP_URL: 'https://example.invalid', ADMIN_SESSION_SECRET: 'test-session-secret-for-local-fixture',
    OPENAI_AGENT_ENABLED: 'true', OPENAI_API_KEY: 'fixture', OPENAI_MASTER_AGENT_ID: 'agent_fixture', OPENAI_B2C_LIVE_REVIEW_ENABLED: 'true',
    PAYSTACK_SECRET_KEY: 'sk_live_fixture' };
  const previous = Object.keys(settings).map(name => [name, process.env[name]] as const);
  const reference = 'SW-0123456789ABCDEF';
  const existingRun = 'a'.repeat(48);
  const order = { _id: 'fixture-order', customerType: 'b2c', reference, paymentMode: 'live', status: 'paid', paidAt: new Date(),
    total: 5000, paystackTransactionId: '123', fulfillmentRevision: 1, aiReview: { state: 'queued', runId: existingRun, attempts: 0 } };
  let writes = 0;
  const storage = {
    findOne: async () => order,
    async updateOne(filter: Record<string, unknown>, update: { $set: Record<string, string> }) {
      assert.equal(filter['aiReview.runId'], existingRun);
      assert.equal(filter.fulfillmentRevision, 1);
      order.aiReview.runId = update.$set['aiReview.runId'];
      writes++;
      return { matchedCount: 1 };
    }
  } as unknown as Parameters<typeof confirmLiveOrderReview>[2];
  try {
    Object.assign(process.env, settings);
    const data = { purpose: 'live-agent-review', staffId: 'staff-fixture', reference, status: 'paid', revision: 1, runId: existingRun, state: 'queued' };
    const token = sign({ ...data, exp: Date.now() + 60000 });
    await assert.rejects(confirmLiveOrderReview(token, 'other-staff', storage), /another staff/);
    await assert.rejects(confirmLiveOrderReview(sign({ ...data, exp: Date.now() - 1 }), 'staff-fixture', storage), /expired/);
    assert.equal(writes, 0);
    assert.equal(await confirmLiveOrderReview(token, 'staff-fixture', storage), reference);
    await assert.rejects(confirmLiveOrderReview(token, 'staff-fixture', storage), /changed/);
    assert.equal(writes, 1);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
