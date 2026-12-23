import 'server-only';
import { z } from 'zod';

export const agentsUrl = 'https://api.openai.com/v1/agents';
const sessionsUrl = `${agentsUrl}/sessions`;
const tokenUsage = z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() });
const providerEvent = z.object({
  type: z.string(),
  session_id: z.string().nullish(),
  session: z.object({ id: z.string() }).nullish(),
  turn: z.object({
    subagent_id: z.string().nullish(),
    usage: tokenUsage.nullish()
  }).nullish(),
  usage: tokenUsage.nullish(),
  item_id: z.string().nullish(),
  output_index: z.number().int().nullish(),
  content_index: z.number().int().nullish(),
  text: z.string().nullish()
});

export class HostedAgentError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

export function hostedAgentHeaders(config: { key: string; projectId?: string }) {
  return {
    Authorization: 'Bearer ' + config.key, 'OpenAI-Beta': 'agents=v1',
    ...(config.projectId && { 'OpenAI-Project': config.projectId })
  };
}

type DriveTestConnection = { serverUrl: string; credentialId: string; vaultId: string };
export const driveToolNames = ['get_file_metadata', 'search_files'] as const;

async function sessionItems(sessionId: string, headers: HeadersInit, signal: AbortSignal, request: typeof fetch) {
  const response = await request(`${sessionsUrl}/${encodeURIComponent(sessionId)}/items?order=asc&limit=100`, {
    headers, signal, cache: 'no-store', redirect: 'error'
  });
  if (!response.ok) throw new HostedAgentError('OpenAI could not return the Google Drive tool results.');
  const result = z.object({ data: z.array(z.unknown()), has_more: z.boolean().optional() }).parse(await response.json());
  if (result.has_more) throw new HostedAgentError('OpenAI returned more session activity than this Drive test can verify.');
  return result.data;
}

async function* readEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let received = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      received += value.byteLength;
      if (received > 1_000_000) throw new HostedAgentError('The hosted agent returned more data than this sandbox allows.');
      buffer += decoder.decode(value, { stream: true });
      let boundary = /\r?\n\r?\n/.exec(buffer);
      while (boundary) {
        const data = buffer.slice(0, boundary.index).split(/\r?\n/)
          .filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (data && data !== '[DONE]') yield providerEvent.parse(JSON.parse(data));
        boundary = /\r?\n\r?\n/.exec(buffer);
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function runHostedAgent(question: string, config: {
  key: string; agentId: string; projectId?: string; outputSchema?: Record<string, unknown>; timeoutMs?: number;
  files?: { file_id: string; path: string; type: 'file_id' }[];
  driveTest?: DriveTestConnection;
  traceId?: string;
}, request = fetch) {
  const headers = hostedAgentHeaders(config);
  const drive = config.driveTest;
  const signal = AbortSignal.timeout(config.timeoutMs ?? 25000);
  let sessionId: string | undefined;
  try {
    const response = await request(sessionsUrl, {
      method: 'POST', cache: 'no-store', redirect: 'error', signal,
      headers: { ...headers, ...(config.traceId && { 'X-Client-Request-Id': config.traceId }), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        agent_id: config.agentId,
        agent: {
          tools: drive ? [{
            type: 'mcp', server_label: 'googledrive_v3', transport: { type: 'http', server_url: drive.serverUrl },
            credential_id: drive.credentialId, connection_origin: 'service', allowed_tools: driveToolNames, required: true
          }] : [],
          ...((config.files || drive) && { multi_agent: { enabled: false } }),
          ...(config.outputSchema && { text: { format: { type: 'json_schema', schema: config.outputSchema } } })
        },
        environment: config.files?.length ? {
          type: 'openai_hosted', container_size: 'small', network: { access: 'disabled' }, files: config.files
        } : { type: 'none' },
        ...(drive && { vault_ids: [drive.vaultId], review: 'none' }),
        spend_control: { limit: drive ? 10 : 5 },
        input: question,
        stream: true
      })
    });
    if ([401, 403, 404].includes(response.status)) throw new HostedAgentError('OpenAI could not access the saved agent. Check that the API key has Agents API access to the project that owns OPENAI_AGENT_ID.');
    if (response.status === 429) throw new HostedAgentError('OpenAI rejected the request because of a rate or usage limit. Check the API project limits.', 429);
    if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
      throw new HostedAgentError('OpenAI could not start the hosted agent session.');
    }

    const parts = new Map<string, { item?: string; text: string; output: number; content: number }>();
    for await (const event of readEvents(response.body)) {
      sessionId ??= event.session_id || event.session?.id;
      if (event.type === 'agent.session.turn.output_text.done' && typeof event.text === 'string') {
        const output = event.output_index ?? 0;
        const content = event.content_index ?? 0;
        parts.set(JSON.stringify([event.item_id, output, content]), { item: event.item_id ?? undefined, text: event.text, output, content });
      }
      if (event.type === 'agent.session.turn.completed' && event.turn && !event.turn.subagent_id) {
        const messages = [...parts.values()];
        const finalItem = messages.at(-1)?.item;
        // A hosted file review can stream progress commentary before the final structured message.
        const answer = (config.files && finalItem ? messages.filter(part => part.item === finalItem) : messages)
          .sort((a, b) => a.output - b.output || a.content - b.content)
          .map(part => part.text).join('\n').trim();
        if (!answer && !drive) throw new HostedAgentError('The hosted agent completed without a text answer.');
        const usage = event.turn.usage ?? event.usage;
        if (drive && !sessionId) throw new HostedAgentError('OpenAI returned no session ID for this Drive test.');
        const driveItems = drive && sessionId ? await sessionItems(sessionId, headers, signal, request) : undefined;
        return { answer, sources: [], usage: usage ? { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens } : null,
          ...(driveItems && { driveItems }) };
      }
      if (event.type === 'agent.session.requires_action') {
        if (drive) throw new HostedAgentError('OpenAI requested approval or additional input. The Drive test was stopped.', 409);
        throw new HostedAgentError('The hosted agent requested an action that is unavailable in the text-only sandbox.');
      }
      if (['error', 'agent.session.failed', 'agent.session.environment.failed'].includes(event.type) ||
          ['agent.session.turn.failed', 'agent.session.turn.cancelled'].includes(event.type) && !event.turn?.subagent_id) {
        if (drive && sessionId) {
          const driveItems = await sessionItems(sessionId, headers, signal, request);
          return { answer: '', sources: [], usage: null, driveItems, driveTurnFailed: true };
        }
        throw new HostedAgentError('The hosted agent did not complete this run. Check the Agents API session in your OpenAI project.');
      }
    }
    throw new HostedAgentError('The hosted agent disconnected before completing its answer.');
  } catch (error) {
    if (signal.aborted) throw new HostedAgentError('The hosted agent took too long to respond.', 504);
    throw error;
  } finally {
    if (sessionId) {
      const url = sessionsUrl + '/' + encodeURIComponent(sessionId);
      const deleteSession = () => request(url, {
        method: 'DELETE', redirect: 'error', headers, signal: AbortSignal.timeout(3000)
      });
      try {
        let result = await deleteSession();
        if (result.status === 409) {
          const cancelled = await request(url + '/events', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ events: [{ type: 'agent.session.input.cancel' }] })
          });
          if (cancelled.ok) result = await deleteSession();
        }
        if (!result.ok && result.status !== 404) console.warn('Hosted sandbox session cleanup failed', { status: result.status });
      } catch {
        console.warn('Hosted sandbox session cleanup failed');
      }
    }
  }
}

export function corporateAgentConfig() {
  const key = process.env.OPENAI_API_KEY?.trim();
  const agentId = process.env.OPENAI_MASTER_AGENT_ID?.trim() || process.env.OPENAI_AGENT_ID?.trim();
  const projectId = process.env.OPENAI_PROJECT_ID?.trim();
  if (process.env.OPENAI_CORPORATE_AGENT_ENABLED !== 'true' || !key || !agentId ||
      !/^agent_[A-Za-z0-9_-]{1,58}$/.test(agentId)) return null;
  return { key, agentId, ...(projectId && { projectId }) };
}
