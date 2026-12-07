import { failure, limit, sameOrigin } from '@/lib/server';
import { requireStaff } from '@/lib/staff';
import { driveTestSetup, testDriveConnection } from '@/lib/openai-drive-test';
import { HostedAgentError } from '@/lib/openai-hosted-agent';

export const maxDuration = 90;
const headers = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('agent:sandbox');
    const { config, message } = driveTestSetup();
    if (!config) return Response.json({ error: message }, { status: 503, headers });
    await limit(request, 'agent-drive-test-' + staff.id, 3, 5000);
    try {
      const result = await testDriveConnection(config);
      console.info('agent_drive_test', { actor: staff.id, outcome: 'completed', fileCount: result.files.length });
      return Response.json(result, { headers });
    } catch (error) {
      const timeout = error instanceof Error && error.name === 'TimeoutError';
      const status = error instanceof HostedAgentError ? error.status : timeout ? 504 : 502;
      const message = error instanceof HostedAgentError ? error.message : timeout ? 'OpenAI took too long to respond.' : 'Could not complete the live Google Drive test.';
      console.warn('agent_drive_test', { actor: staff.id, outcome: 'failed', status });
      return Response.json({ error: message }, { status, headers });
    }
  } catch (error) {
    return failure(error);
  }
}
