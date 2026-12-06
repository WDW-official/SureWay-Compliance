import assert from 'node:assert/strict';
import test from 'node:test';
import { recordVerifiedPayment } from '../lib/paystack';
import { POST } from '../app/api/admin/orders/agent-review/route';
import { buildPilotInput, executePaidReview, newPaidReview, requestPilotAssessment, reviewPilotOrder } from '../lib/b2c-agent-pilot';

const reference = 'SW-0000000000000001';
const now = new Date('2026-12-05T11:00:00Z');
const order = {
  reference, name: 'private name', email: 'private@example.invalid', phone: 'private phone',
  plate: 'private plate', address: 'private address', total: 7225, paystackTransactionId: 'private transaction',
  vehicleType: 'Car', services: ['vehicle-licence', 'private-service'],
  uploads: [{ name: 'private file', url: 'https://example.invalid/private-file', documentType: 'vehicle-licence' }],
  documentsBelongToVehicle: true
};

test('the agent sees only allowed synthetic order metadata and the staff decision', async () => {
  const input = buildPilotInput(order);
  const serialized = JSON.stringify(input);
  assert.doesNotMatch(serialized, /private|SW-0000|example\.invalid/);
  assert.deepEqual(input.services, ['Vehicle licence']);
  assert.deepEqual(input.supportingDocumentTypes, ['vehicle-licence']);
  const config = { key: 'fixture', agentId: 'agent_fixture', projectId: 'proj_fixture' };
  const result = await requestPilotAssessment(config, input, 'accept', async (_url, options) => {
    if (options?.method === 'DELETE') return new Response(null, { status: 204 });
    const body = JSON.parse(String(options?.body));
    assert.equal(new Headers(options?.headers).get('OpenAI-Project'), 'proj_fixture');
    assert.equal(body.agent.text.format.type, 'json_schema');
    assert.deepEqual(body.agent.tools, []);
    assert.match(body.input, /"decision":"accept"/);
    const events = [
      { type: 'agent.session.turn.output_text.done', session_id: 'sess_fixture', text: '{"summary":"Staff decision acknowledged."}' },
      { type: 'agent.session.turn.completed', session_id: 'sess_fixture', turn: {} }
    ];
    return new Response(events.map(value => 'data: ' + JSON.stringify(value) + '\n\n').join(''), {
      headers: { 'Content-Type': 'text/event-stream' }
    });
  });
  assert.equal(result.summary, 'Staff decision acknowledged.');
});

test('claims a paid test order once, persists the assessment and records the human decision and acknowledgement', async () => {
  type Storage = NonNullable<Parameters<typeof reviewPilotOrder>[4]> & Parameters<typeof executePaidReview>[0];
  let revision = 3;
  const review: Record<string, unknown> = newPaidReview(now, now);
  const fixture = () => ({ ...order, _id: 'fixture', status: 'paid', fulfillmentRevision: revision, aiReview: structuredClone(review) });
  const actions: string[] = [...(review.history as { action: string }[]).map(event => event.action)];
  const apply = (update: {
    $set?: Record<string, unknown>; $inc?: Record<string, number>; $unset?: Record<string, unknown>; $push?: Record<string, { action: string }>;
  }) => {
    for (const [key, value] of Object.entries(update.$set ?? {})) review[key.split('.')[1]] = value;
    for (const [key, delta] of Object.entries(update.$inc ?? {})) {
      const field = key.split('.')[1];
      review[field] = Number(review[field]) + delta;
    }
    for (const key of Object.keys(update.$unset ?? {})) delete review[key.split('.')[1]];
    if (update.$push?.['aiReview.history']) actions.push(update.$push['aiReview.history'].action);
    return { matchedCount: 1 };
  };
  const storage = {
    async findOneAndUpdate(query: Record<string, unknown>, update: Parameters<typeof apply>[0]) {
      assert.deepEqual(query.$and, [{ $or: [{ paymentMode: 'test' }, { paymentMode: { $exists: false }, testCheckout: true }] }]);
      assert.equal(query.customerType, 'b2c');
      assert.deepEqual(query.paidAt, { $type: 'date' });
      if (!['queued', 'followup_queued'].includes(String(review.state))) return null;
      apply(update);
      return fixture();
    },
    async findOne(query: Record<string, unknown>) {
      return query['aiReview.runId'] === review.runId && query['aiReview.state'] === review.state ? fixture() : null;
    },
    async updateOne(query: Record<string, unknown>, update: Parameters<typeof apply>[0]) {
      if (query['aiReview.runId'] !== review.runId ||
          query['aiReview.state'] && query['aiReview.state'] !== review.state ||
          query.fulfillmentRevision !== undefined && query.fulfillmentRevision !== revision) return { matchedCount: 0 };
      return apply(update);
    }
  } as unknown as Storage;

  const assessment = { findings: 'needs_staff_check', nextStep: 'check_supporting_documents', summary: 'Check the evidence.' } as const;
  let calls = 0;
  const assess = async () => { calls++; return assessment; };
  const [first, replay] = await Promise.all([executePaidReview(storage, reference, assess), executePaidReview(storage, reference, assess)]);
  assert.deepEqual([first, replay], [true, false]);
  assert.equal(calls, 1);
  assert.equal(review.state, 'awaiting_review');
  const assessmentRun = String(review.runId);
  assert.equal(await reviewPilotOrder(reference, assessmentRun, 'staff-fixture', 'accept', storage), true);
  assert.equal(await reviewPilotOrder(reference, assessmentRun, 'staff-fixture', 'accept', storage), false);
  await executePaidReview(storage, reference, async (_input, decision) => {
    assert.equal(decision, 'accept');
    return { summary: 'Acknowledged.' };
  });
  assert.equal(review.state, 'reviewed');
  assert.equal(review.acknowledgement, 'Acknowledged.');
  assert.deepEqual(actions, ['order_received', 'payment_verified', 'assessment_queued', 'agent_started', 'assessment_ready', 'staff_accept', 'agent_started', 'agent_acknowledged_decision']);
  review.state = 'awaiting_review';
  revision++;
  assert.equal(await reviewPilotOrder(reference, String(review.runId), 'staff-fixture', 'accept', storage), false);
  assert.equal(review.state, 'stale');
});

test('verified payment atomically queues one assessment for an eligible test order', async () => {
  let stored: Record<string, unknown> = { ...order, _id: 'test-order', paymentMode: 'test', customerType: 'b2c', status: 'payment_pending', createdAt: now };
  let claims = 0;
  const adapter = {
    findOne: async () => stored,
    async findOneAndUpdate(query: Record<string, unknown>, update: { $set: Record<string, unknown> }) {
      assert.equal(query.status, 'payment_pending');
      claims++;
      stored = { ...stored, ...update.$set };
      return stored;
    }
  } as unknown as Parameters<typeof recordVerifiedPayment>[0];
  const payment = { reference, amount: 722500, id: 123, status: 'success', currency: 'NGN', domain: 'test' };
  await assert.rejects(recordVerifiedPayment(adapter, { ...payment, amount: 1 }, 'test', true), /does not match/);
  await assert.rejects(recordVerifiedPayment(adapter, { ...payment, domain: 'live' }, 'live', true), /Invalid payment mode for this order/);
  await assert.rejects(recordVerifiedPayment(adapter, payment, 'live', true), /Invalid Paystack payment mode/);
  assert.equal(claims, 0);
  assert.equal((await recordVerifiedPayment(adapter, payment, 'test', true)).order.status, 'paid');
  const queued = stored.aiReview;
  assert.equal((queued as {state: string}).state, 'queued');
  assert.equal(stored.submissionState, 'pending');
  await recordVerifiedPayment(adapter, payment, 'test', true);
  assert.equal(claims, 1);
  assert.equal(stored.aiReview, queued);
  stored = { ...order, _id: 'live-order', paymentMode: 'live', customerType: 'b2c', status: 'payment_pending' };
  await recordVerifiedPayment(adapter, { ...payment, domain: 'live' }, 'live', true);
  assert.equal(stored.aiReview, undefined);
  assert.equal(stored.submissionState, 'pending');
});

test('the staff action requires authentication before reading or processing orders', async () => {
  const request = new Request('http://localhost/api/admin/orders/agent-review', {
    method: 'POST', headers: { Origin: 'http://localhost' }
  });
  assert.equal((await POST(request)).status, 401);
});
