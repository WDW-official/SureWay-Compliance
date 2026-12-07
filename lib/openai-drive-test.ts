import 'server-only';
import { z } from 'zod';
import { operationsAgentConfig } from './openai-operations';
import { agentsUrl, driveToolNames, hostedAgentHeaders, HostedAgentError, runHostedAgent } from './openai-hosted-agent';

const folderId = '1MCLpTC2y1l4ui6jwU1l-T2GrFSJOk6VB';
const folderQuery = `'${folderId}' in parents and trashed = false`;
const folderMimeType = 'application/vnd.google-apps.folder';
const mcpTool = z.object({
  type: z.literal('mcp'), server_label: z.literal('googledrive_v3'),
  credential_id: z.string().min(1), allowed_tools: z.array(z.string()),
  transport: z.object({ type: z.literal('http'), server_url: z.url({ protocol: /^https$/ }) })
});
const savedAgent = z.object({ id: z.string(), tools: z.array(z.unknown()) });
const toolCall = z.object({
  type: z.literal('mcp_call'), server_label: z.literal('googledrive_v3'),
  name: z.enum(driveToolNames), status: z.string(), arguments: z.unknown(), output: z.unknown().optional(), error: z.unknown().optional()
});
const driveFile = z.object({ id: z.string().min(1), title: z.string().max(1024), mimeType: z.string().max(255) });
const childFile = driveFile.extend({ parentId: z.literal(folderId) });
const searchPage = z.object({ files: z.array(childFile).max(100), nextPageToken: z.string().nullish() });
const providerError = z.object({ status: z.number().int().min(400).max(599) });

export function driveTestSetup() {
  if ((process.env.OPENAI_DRIVE_TEST_ENABLED ?? 'true') !== 'true') {
    return { config: null, message: 'Set OPENAI_DRIVE_TEST_ENABLED=true on the server to enable this test.' };
  }
  const config = operationsAgentConfig();
  if (config?.mode !== 'hosted') {
    return { config: null, message: 'Configure the hosted Master Operations Agent on the server before running this test.' };
  }
  const vaultId = process.env.OPENAI_AGENT_VAULT_ID?.trim();
  if (!vaultId || !/^vault_[A-Za-z0-9_-]+$/.test(vaultId)) {
    return { config: null, message: 'Set OPENAI_AGENT_VAULT_ID to the existing OpenAI Google Drive vault ID.' };
  }
  return { config: { ...config, vaultId }, message: null };
}

function decodeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function driveOutput(item: z.infer<typeof toolCall>) {
  const envelope = z.object({
    structuredContent: z.unknown().optional(), isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional()
  }).safeParse(decodeJson(item.output));
  if (item.status !== 'completed' || item.error || !envelope.success || envelope.data.isError) {
    const error = providerError.safeParse(decodeJson(item.error));
    const status = error.success ? ` (HTTP ${error.data.status})` : '';
    throw new HostedAgentError(`Google Drive ${item.name} failed${status}. Check the saved connection and folder access.`);
  }
  return envelope.data.structuredContent ?? decodeJson(envelope.data.content?.find(part => part.type === 'text')?.text);
}

export async function testDriveConnection(config: NonNullable<ReturnType<typeof driveTestSetup>['config']>, request = fetch) {
  const response = await request(`${agentsUrl}/${encodeURIComponent(config.agentId)}`, {
    headers: hostedAgentHeaders(config), signal: AbortSignal.timeout(12000), cache: 'no-store', redirect: 'error'
  });
  if ([401, 403, 404].includes(response.status)) {
    throw new HostedAgentError('The server’s OpenAI key could not access the saved Master Operations Agent.');
  }
  if (!response.ok) throw new HostedAgentError('OpenAI could not load the saved agent configuration.', response.status === 429 ? 429 : 502);
  const agent = savedAgent.parse(await response.json());
  const connections = agent.tools.map(tool => mcpTool.safeParse(tool)).filter(tool => tool.success);
  const connection = connections.length === 1 ? connections[0].data : undefined;
  if (agent.id !== config.agentId || !connection || !driveToolNames.every(name => connection.allowed_tools.includes(name))) {
    throw new HostedAgentError('The saved agent does not expose the required read-only Google Drive tools.');
  }
  const result = await runHostedAgent(
    `Use only googledrive_v3. Call get_file_metadata with fileId ${folderId} and excludeContentSnippets true. ` +
    `Call search_files with the exact query ${JSON.stringify(folderQuery)}, pageSize 100, and excludeContentSnippets true. ` +
    'Follow any page token with the same query. Retrieve folder and direct child metadata only.',
    { ...config, timeoutMs: 45000, driveTest: {
      serverUrl: connection.transport.server_url, credentialId: connection.credential_id, vaultId: config.vaultId
    } }, request
  );

  let folder: z.infer<typeof driveFile> | undefined;
  const files = new Map<string, z.infer<typeof driveFile>>();
  let complete = false;
  for (const item of result.driveItems ?? []) {
    const parsed = toolCall.safeParse(item);
    if (!parsed.success) continue;
    const call = parsed.data;
    const args = decodeJson(call.arguments);
    if (call.name === 'get_file_metadata') {
      if (!z.object({ fileId: z.literal(folderId) }).safeParse(args).success) continue;
      const value = driveFile.safeParse(driveOutput(call));
      if (value.success && value.data.id === folderId && value.data.mimeType === folderMimeType) folder = value.data;
    } else {
      if (!z.object({ query: z.literal(folderQuery) }).safeParse(args).success) continue;
      const value = searchPage.safeParse(driveOutput(call));
      if (!value.success) throw new HostedAgentError('Google Drive returned a file list that could not be verified for the requested folder.');
      for (const { id, title, mimeType } of value.data.files) files.set(id, { id, title, mimeType });
      complete = !value.data.nextPageToken;
    }
  }
  if (result.driveTurnFailed) throw new HostedAgentError('OpenAI stopped the Drive test before the agent completed the turn.');
  if (!folder || !complete) throw new HostedAgentError('Google Drive did not return verified folder metadata and a complete child list.');
  return { folder, files: [...files.values()] };
}
