import assert from 'node:assert/strict';
import test from 'node:test';
import { runHostedAgent } from '../lib/openai-hosted-agent';
import { operationsAgentConfig } from '../lib/openai-operations';

const config = { key: 'test-key', agentId: 'agent_fixture' };
const event = (value: Record<string, unknown>) => 'data: ' + JSON.stringify({ session_id: 'sess_fixture', ...value }) + '\r\n\r\n';

test('saved agent mode takes precedence, with the existing sandbox as a fallback', () => {
  const settings = { NODE_ENV: 'development', OPENAI_AGENT_ENABLED: 'true', APP_URL: 'http://localhost:3001', OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'fixture-model' };
  const names = [...Object.keys(settings), 'OPENAI_AGENT_ID', 'OPENAI_MASTER_AGENT_ID', 'OPENAI_PROJECT_ID'];
  const previous = new Map(names.map(name => [name, process.env[name]]));
  try {
    Object.assign(process.env, settings, { OPENAI_AGENT_ID: config.agentId });
    delete process.env.OPENAI_MASTER_AGENT_ID;
    delete process.env.OPENAI_PROJECT_ID;
    assert.deepEqual(operationsAgentConfig(), { mode: 'hosted', ...config });
    process.env.OPENAI_AGENT_ID = 'g-custom';
    assert.equal(operationsAgentConfig(), null);
    delete process.env.OPENAI_AGENT_ID;
    assert.deepEqual(operationsAgentConfig(), { mode: 'responses', key: config.key, model: 'fixture-model' });
    process.env.APP_URL = 'https://app.example.invalid';
    assert.equal(operationsAgentConfig(), null);
    Object.assign(process.env, { NODE_ENV: 'production', OPENAI_AGENT_ID: config.agentId });
    assert.deepEqual(operationsAgentConfig(), { mode: 'hosted', ...config });
    delete process.env.OPENAI_AGENT_ID;
    assert.deepEqual(operationsAgentConfig(), { mode: 'responses', key: config.key, model: 'fixture-model' });
    process.env.APP_URL = 'http://app.example.invalid';
    assert.equal(operationsAgentConfig(), null);
    process.env.APP_URL = 'https://app.example.invalid';
    process.env.OPENAI_AGENT_ENABLED = 'false';
    assert.equal(operationsAgentConfig(), null);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else Object.assign(process.env, { [name]: value });
    }
  }
});

test('uses the saved agent with tools disabled, reads split events and cleans up its session', async () => {
  const requests: string[] = [];
  const stub: typeof fetch = async (url, options) => {
    requests.push(String(url));
    if (options?.method === 'DELETE') return new Response(null, { status: 204 });
    const body = JSON.parse(String(options?.body));
    assert.equal(body.agent_id, config.agentId);
    assert.deepEqual(body.agent, { tools: [] });
    assert.deepEqual(body.environment, { type: 'none' });
    assert.equal(body.spend_control.limit, 5);
    assert.equal(new Headers(options?.headers).get('OpenAI-Beta'), 'agents=v1');
    const data = new TextEncoder().encode(
      event({ type: 'agent.session.turn.started', output_index: null, content_index: null }) +
      event({ type: 'agent.session.turn.output_text.done', item_id: 'msg_a', output_index: 0, content_index: 1, text: 'Second' }) +
      event({ type: 'agent.session.turn.output_text.done', item_id: 'msg_a', output_index: 0, content_index: 0, text: 'First' }) +
      event({ type: 'agent.session.turn.completed', turn: { subagent_id: null, usage: { input_tokens: 12, output_tokens: 7 } } })
    );
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(data.subarray(0, 23));
        controller.enqueue(data.subarray(23));
        controller.close();
      }
    }), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  assert.deepEqual(await runHostedAgent('Synthetic test', config, stub), {
    answer: 'First\nSecond', sources: [], usage: { inputTokens: 12, outputTokens: 7 }
  });
  assert.deepEqual(requests, ['https://api.openai.com/v1/agents/sessions', 'https://api.openai.com/v1/agents/sessions/sess_fixture']);
});

test('refuses an action request and cleans up without sending any tool result', async () => {
  const methods: string[] = [];
  const stub: typeof fetch = async (_url, options) => {
    methods.push(options?.method ?? 'GET');
    if (options?.method === 'DELETE') return new Response(null, { status: 204 });
    return new Response(event({ type: 'agent.session.requires_action' }), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  await assert.rejects(runHostedAgent('Synthetic test', config, stub), /unavailable in the text-only sandbox/);
  assert.deepEqual(methods, ['POST', 'DELETE']);
  await assert.rejects(runHostedAgent('Synthetic test', config, async () => new Response(null, { status: 403 })), /could not access the saved agent/);
});

test('a file review returns the final structured message after progress commentary', async () => {
  const attachment = { type: 'file_id' as const, file_id: 'file-fixture', path: '/workspace/document.pdf' };
  const stub: typeof fetch = async (_url, options) => {
    if (options?.method === 'DELETE') return new Response(null, { status: 204 });
    const body = JSON.parse(String(options?.body));
    assert.deepEqual(body.environment.files, [attachment]);
    assert.deepEqual(body.environment.network, { access: 'disabled' });
    return new Response(
      event({ type: 'agent.session.turn.output_text.done', item_id: 'progress', text: 'I will read the document.' }) +
      event({ type: 'agent.session.turn.output_text.done', item_id: 'final', text: '{"summary":"Read the document."}' }) +
      event({ type: 'agent.session.turn.completed', turn: {} }),
      { headers: { 'Content-Type': 'text/event-stream' } }
    );
  };
  const result = await runHostedAgent('Synthetic file review', { ...config, files: [attachment] }, stub);
  assert.deepEqual(JSON.parse(result.answer), { summary: 'Read the document.' });
});

test('cancels an active test turn when OpenAI refuses to delete its session', async () => {
  const requests: string[] = [];
  const stub: typeof fetch = async (url, options) => {
    requests.push(options?.method + ' ' + new URL(String(url)).pathname);
    if (String(url).endsWith('/events')) {
      assert.deepEqual(JSON.parse(String(options?.body)), { events: [{ type: 'agent.session.input.cancel' }] });
      return new Response(null, { status: 202 });
    }
    if (options?.method === 'DELETE') return new Response(null, { status: requests.length === 2 ? 409 : 204 });
    return new Response(event({ type: 'agent.session.created' }), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  await assert.rejects(runHostedAgent('Synthetic test', config, stub), /disconnected/);
  assert.deepEqual(requests, [
    'POST /v1/agents/sessions',
    'DELETE /v1/agents/sessions/sess_fixture',
    'POST /v1/agents/sessions/sess_fixture/events',
    'DELETE /v1/agents/sessions/sess_fixture'
  ]);
});
