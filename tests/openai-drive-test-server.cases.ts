import assert from 'node:assert/strict';
import test from 'node:test';
import { POST } from '../app/api/admin/agent/drive-test/route';
import { testDriveConnection } from '../lib/openai-drive-test';

const folderId = '1MCLpTC2y1l4ui6jwU1l-T2GrFSJOk6VB';
const config = { mode: 'hosted' as const, key: 'fixture', agentId: 'agent_fixture', vaultId: 'vault_fixture' };
const folder = { id: folderId, title: 'Test folder', mimeType: 'application/vnd.google-apps.folder' };
const file = { id: 'child', title: 'Test file', mimeType: 'application/pdf' };

test('the live test displays verified Drive tool output and requests only the saved read tools', async () => {
  const requests: string[] = [];
  const request: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    requests.push(`${options?.method ?? 'GET'} ${url.pathname}`);
    if (url.pathname.endsWith(config.agentId)) return Response.json({ id: config.agentId, tools: [{
      type: 'mcp', server_label: 'googledrive_v3', transport: { type: 'http', server_url: 'https://example.invalid/mcp' },
      allowed_tools: ['get_file_metadata', 'search_files', 'write_fixture'], credential_id: 'cred_fixture'
    }] });
    if (options?.method === 'POST') {
      const body = JSON.parse(String(options.body));
      assert.deepEqual(body.vault_ids, [config.vaultId]);
      assert.equal(body.review, 'none');
      assert.deepEqual(body.environment, { type: 'none' });
      assert.deepEqual(body.agent.tools.map((tool: { allowed_tools: string[] }) => tool.allowed_tools), [['get_file_metadata', 'search_files']]);
      assert.match(body.input, new RegExp(folderId));
      return new Response('data: {"type":"agent.session.turn.completed","session_id":"sess_fixture","turn":{}}\n\n', {
        headers: { 'Content-Type': 'text/event-stream' }
      });
    }
    if (options?.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json({ data: [
      { type: 'mcp_call', server_label: 'googledrive_v3', name: 'get_file_metadata', status: 'completed',
        arguments: { fileId: folderId }, output: { structuredContent: { ...folder, owner: 'not for the UI' } } },
      { type: 'mcp_call', server_label: 'googledrive_v3', name: 'search_files', status: 'completed',
        arguments: { query: `'${folderId}' in parents and trashed = false` }, output: { structuredContent: { files: [{ ...file, parentId: folderId }] } } }
    ] });
  };
  assert.deepEqual(await testDriveConnection(config, request), { folder, files: [file] });
  assert.deepEqual(requests, ['GET /v1/agents/agent_fixture', 'POST /v1/agents/sessions',
    'GET /v1/agents/sessions/sess_fixture/items', 'DELETE /v1/agents/sessions/sess_fixture']);
});

test('the Drive test requires staff authentication before contacting OpenAI', async () => {
  const request = new Request('http://localhost/api/admin/agent/drive-test', { method: 'POST', headers: { Origin: 'http://localhost' } });
  assert.equal((await POST(request)).status, 401);
});
