import assert from 'node:assert/strict';
import test from 'node:test';
import { recordVerifiedPayment } from '../lib/paystack';
import { POST } from '../app/api/admin/orders/agent-review/route';
import { buildOrderReviewDetails, buildPilotInput, executePaidReview, newPaidReview, paidReviewConfig, requestPilotAssessment, reviewPilotOrder } from '../lib/b2c-agent-pilot';
import { nameOrderUploads } from '../lib/order-upload-names';

const reference = 'SW-0000000000000001';
const now = new Date('2026-12-05T11:00:00Z');
const order = {
  reference, name: 'private name', email: 'private@example.invalid', phone: 'private phone',
  plate: 'private plate', address: 'private address', total: 7225, paystackTransactionId: 'private transaction',
  vehicleType: 'Car', services: ['vehicle-licence', 'private-service'],
  uploads: [{ name: 'private file', url: 'https://example.invalid/private-file', documentType: 'vehicle-licence' }],
  documentsBelongToVehicle: true
};

test('new permit orders are reviewed under the evidence rule in effect when they were placed', () => {
  const application = { ...order, services: ['cmr'], requests: { cmr: 'new' } };
  assert.deepEqual(buildPilotInput(application).permitEvidence, {
    acceptableDocumentTypes: ['vehicle-licence'], evidenceTypePresent: true
  });
  assert.deepEqual(buildPilotInput({ ...application, permitEvidenceVersion: 2 }).permitEvidence, {
    acceptableDocumentTypes: ['proof-of-ownership'], evidenceTypePresent: false
  });
});

test('review distinguishes legacy renewals from current mixed applications', () => {
  const renewal = { ...order, services: ['tint'], requests: { tint: 'renewal' }, uploads: [{ documentType: 'proof-of-ownership' }] };
  assert.equal(buildPilotInput({ ...renewal, permitEvidenceVersion: 2 }).permitEvidence?.evidenceTypePresent, true);
  const current = { ...renewal, permitEvidenceVersion: 3 };
  assert.equal(buildPilotInput(current).permitEvidence?.evidenceTypePresent, false);
  const mixed = { ...current, services: ['tint', 'speed-limiter'], requests: { tint: 'new', 'speed-limiter': 'renewal' } };
  assert.equal(buildPilotInput(mixed).permitEvidence?.evidenceTypePresent, false);
  assert.equal(buildPilotInput({ ...mixed, uploads: [...mixed.uploads, ...order.uploads] }).permitEvidence?.evidenceTypePresent, true);
});

test('document review includes only selected contact and verified payment fields', () => {
  const details = buildOrderReviewDetails({ ...order, paidAt: now, authorization: { card_number: 'private card' }, accessTokenHash: 'private token' });
  assert.deepEqual(details.customer, { name: order.name, email: order.email, phone: order.phone, address: order.address });
  assert.deepEqual(details.payment, {
    provider: 'Paystack', status: 'verified', amountKobo: 722500, currency: 'NGN', verifiedAt: now,
    transactionId: order.paystackTransactionId, orderReference: reference
  });
  assert.doesNotMatch(JSON.stringify(details), /private card|private token/);
});

test('retail uploads use the plate and upload slot with stable names for duplicates', () => {
  const file = { name: 'scan_123.jpg', publicId: 'sureway/file.pdf', resourceType: 'raw', bytes: 8 };
  const uploads = nameOrderUploads([
    { ...file, documentType: 'proof-of-ownership' },
    { ...file, documentType: 'other', serviceId: 'tint' },
    { ...file, documentType: 'other', serviceId: 'tint' },
    { ...file, documentType: 'other', serviceId: 'insurance' }
  ], 'aaa 123-ab', 'third-party');
  assert.deepEqual(uploads.map(upload => upload.name), [
    'AAA123AB-Proof-of-Ownership.pdf',
    'AAA123AB-Tint-Permit-Supporting-Document.pdf',
    'AAA123AB-Tint-Permit-Supporting-Document-2.pdf',
    'AAA123AB-Third-Party-Insurance-Supporting-Document.pdf'
  ]);
  assert.ok(uploads.every(upload => upload.originalName === file.name && upload.publicId === file.publicId));
  assert.deepEqual(nameOrderUploads(uploads, 'aaa 123-ab', 'third-party'), uploads);
});

test('the live agent receives the slot-based name in the upload and workspace path', async () => {
  const cloudSettings = {
    CLOUDINARY_CLOUD_NAME: 'fixture', CLOUDINARY_API_KEY: 'fixture', CLOUDINARY_API_SECRET: 'fixture'
  };
  const previous = Object.entries(cloudSettings).map(([name, value]) => {
    const original = process.env[name];
    process.env[name] = value;
    return [name, original] as const;
  });
  const content = '%PDF-123';
  const application = { ...order, reviewConsentVersion: 2, make: 'Example make', colour: 'Amber', plate: 'AAA 123 AB', uploads: [{
    name: 'original-scan.pdf', publicId: 'sureway/fixture.pdf', resourceType: 'raw',
    bytes: content.length, documentType: 'proof-of-ownership'
  }] };
  try {
    const expected = 'AAA123AB-Proof-of-Ownership.pdf';
    const calls: string[] = [];
    const result = await requestPilotAssessment({ key: 'fixture', agentId: 'agent_fixture' }, buildPilotInput(application), undefined,
      async (url, options) => {
        const { hostname, pathname } = new URL(String(url));
        if (hostname === 'api.cloudinary.com' || hostname === 'res.cloudinary.com') return new Response(content);
        assert.equal(hostname, 'api.openai.com');
        calls.push(`${options?.method} ${pathname}`);
        if (options?.method === 'DELETE') return new Response(null, { status: 204 });
        if (pathname === '/v1/files') {
          const file = (options?.body as FormData).get('file') as File;
          assert.equal(file.name, expected);
          assert.equal(await file.text(), content);
          return Response.json({ id: 'file-fixture' });
        }
        assert.equal(pathname, '/v1/agents/sessions');
        const body = JSON.parse(String(options?.body));
        assert.deepEqual(body.environment.files, [{ type: 'file_id', file_id: 'file-fixture', path: `/workspace/${expected}` }]);
        assert.match(body.input, /"declaredType":"proof-of-ownership"/);
        assert.match(body.input, /"makeAndModel":"Example make"/);
        assert.match(body.input, /"colour":"Amber"/);
        assert.doesNotMatch(body.input, /original-scan\.pdf/);
        const events = [
          { type: 'agent.session.turn.output_text.done', session_id: 'sess_fixture',
            text: JSON.stringify({ findings: 'metadata_complete', nextStep: 'review_for_assignment', summary: 'Ready for staff review.',
              checks: { readability: 'match', plate: 'manual', make: 'manual', colour: 'manual', insurance: 'not_applicable', speed: 'not_applicable', value: 'not_applicable' } }) },
          { type: 'agent.session.turn.completed', session_id: 'sess_fixture', turn: {} }
        ];
        return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' }
        });
      }, buildOrderReviewDetails(application));
    assert.equal(result.summary, 'Ready for staff review.');
    assert.deepEqual(calls, ['POST /v1/files', 'POST /v1/agents/sessions', 'DELETE /v1/agents/sessions/sess_fixture', 'DELETE /v1/files/file-fixture']);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('the agent sees only allowed synthetic order metadata and the staff decision', async () => {
  const input = buildPilotInput({ ...order, testCheckout: true });
  assert.equal(input.testOrder, true);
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

test('claims a paid live order once, persists the assessment and records the human decision and acknowledgement', async () => {
  type Storage = NonNullable<Parameters<typeof reviewPilotOrder>[5]> & Parameters<typeof executePaidReview>[0];
  let revision = 3;
  let aiDocumentReviewConsent = false;
  const review: Record<string, unknown> = newPaidReview(now, now);
  const fixture = () => ({ ...order, _id: 'fixture', aiDocumentReviewConsent, paymentMode: 'live', status: 'paid', fulfillmentRevision: revision, aiReview: structuredClone(review) });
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
      assert.equal(query.paymentMode, 'live');
      assert.equal(query.customerType, 'b2c');
      assert.deepEqual(query.paidAt, { $type: 'date' });
      if (!['queued', 'followup_queued'].includes(String(review.state))) return null;
      apply(update);
      return fixture();
    },
    async findOne(query: Record<string, unknown>) {
      assert.equal(query.paymentMode, 'live');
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
  const assess: Parameters<typeof executePaidReview>[3] = async (input, _decision, details) => {
    assert.equal(input.testOrder, false);
    assert.doesNotMatch(JSON.stringify(input), /private|SW-0000|example\.invalid/);
    assert.equal(details, undefined);
    calls++;
    return assessment;
  };
  const [first, replay] = await Promise.all([executePaidReview(storage, reference, 'live', assess), executePaidReview(storage, reference, 'live', assess)]);
  assert.deepEqual([first, replay], [true, false]);
  assert.equal(calls, 1);
  assert.equal(review.state, 'awaiting_review');
  const assessmentRun = String(review.runId);
  aiDocumentReviewConsent = true;
  assert.equal(await reviewPilotOrder(reference, assessmentRun, 'staff-fixture', 'accept', 'live', storage), true);
  assert.equal(await reviewPilotOrder(reference, assessmentRun, 'staff-fixture', 'accept', 'live', storage), false);
  await executePaidReview(storage, reference, 'live', async (_input, decision, details) => {
    assert.equal(decision, 'accept');
    assert.equal(details, undefined);
    return { summary: 'Acknowledged.' };
  });
  assert.equal(review.state, 'reviewed');
  assert.equal(review.acknowledgement, 'Acknowledged.');
  assert.deepEqual(actions, ['order_received', 'payment_verified', 'assessment_queued', 'agent_started', 'assessment_ready', 'staff_accept', 'agent_started', 'agent_acknowledged_decision']);
  review.state = 'awaiting_review';
  revision++;
  assert.equal(await reviewPilotOrder(reference, String(review.runId), 'staff-fixture', 'accept', 'live', storage), false);
  assert.equal(review.state, 'stale');
  review.state = 'queued';
  delete review.decision;
  await executePaidReview(storage, reference, 'live', async (_input, _decision, details) => {
    assert.equal(details?.customer.email, order.email);
    assert.equal(details?.files.length, 1);
    return assessment;
  });
  assert.equal(review.state, 'awaiting_review');
});

test('verified payment atomically queues one assessment for eligible test and live orders', async () => {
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
  const livePayment = { ...payment, domain: 'live' };
  await recordVerifiedPayment(adapter, livePayment, 'live', true);
  const liveReview = stored.aiReview;
  assert.equal((liveReview as { state: string }).state, 'queued');
  await recordVerifiedPayment(adapter, livePayment, 'live', true);
  assert.equal(claims, 2);
  assert.equal(stored.aiReview, liveReview);
  assert.equal(stored.submissionState, 'pending');
  stored = { ...order, _id: 'disabled-order', paymentMode: 'live', customerType: 'b2c', status: 'payment_pending' };
  await recordVerifiedPayment(adapter, livePayment, 'live', false);
  assert.equal(stored.aiReview, undefined);
  assert.equal(stored.submissionState, 'pending');
});

test('live review requires production and a hosted agent, and respects the live opt-out', () => {
  const settings = {
    NODE_ENV: 'production', APP_URL: 'https://app.example.invalid', OPENAI_AGENT_ENABLED: 'true',
    OPENAI_API_KEY: 'fixture', OPENAI_MASTER_AGENT_ID: 'agent_fixture', OPENAI_AGENT_ID: undefined,
    OPENAI_B2C_LIVE_REVIEW_ENABLED: undefined, OPENAI_B2C_PILOT_ENABLED: undefined, PAYSTACK_SECRET_KEY: 'sk_live_fixture'
  };
  const previous = Object.keys(settings).map(name => [name, process.env[name]] as const);
  try {
    for (const [name, value] of Object.entries(settings)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    assert.equal(paidReviewConfig()?.paymentMode, 'live');
    process.env.OPENAI_B2C_LIVE_REVIEW_ENABLED = 'false';
    assert.equal(paidReviewConfig(), null);
    delete process.env.OPENAI_B2C_LIVE_REVIEW_ENABLED;
    delete process.env.OPENAI_MASTER_AGENT_ID;
    assert.equal(paidReviewConfig(), null);
    process.env.OPENAI_MASTER_AGENT_ID = 'agent_fixture';
    Object.assign(process.env, { NODE_ENV: 'development', APP_URL: 'http://localhost:3001' });
    assert.equal(paidReviewConfig(), null);
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_fixture';
    assert.equal(paidReviewConfig(), null);
    process.env.OPENAI_B2C_PILOT_ENABLED = 'true';
    assert.equal(paidReviewConfig()?.paymentMode, 'test');
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('the staff action requires authentication before reading or processing orders', async () => {
  const request = new Request('http://localhost/api/admin/orders/agent-review', {
    method: 'POST', headers: { Origin: 'http://localhost' }
  });
  assert.equal((await POST(request)).status, 401);
});
