import { whatsappChannels } from '@/lib/whatsapp-channels';
import { vendorEnabled } from '@/lib/fulfilment';
import { z } from 'zod';
import { requireStaff } from '@/lib/staff';
import { failure, limit, sameOrigin } from '@/lib/server';
import { answerOperationsQuestion, operationsAgentConfig } from '@/lib/openai-operations';
import { HostedAgentError, runHostedAgent } from '@/lib/openai-hosted-agent';
import { driveTestSetup } from '@/lib/openai-drive-test';

const input = z.strictObject({
  question: z.string().trim().min(1).max(500).refine(text =>
    !/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\bSW-[A-F0-9]{16}\b|\bsk-[A-Za-z0-9_-]{12,}/i.test(text),
  'Use a synthetic question without email addresses, live order references or API keys.')
});
const headers = { 'Cache-Control': 'no-store' };
const sandboxContext = 'This SureWay sandbox accepts text questions only. It has no Google Drive access and cannot accept uploads. ' +
  'If asked about the Drive connection, direct staff to Test live Google Drive connection in the AI Operations Centre.';

export async function GET() {
  try {
    await requireStaff('agent:sandbox');
    const config = operationsAgentConfig();
    const drive = driveTestSetup();
    return Response.json({ enabled: !!config, mode: config?.mode ?? null, model: config?.mode === 'responses' ? config.model : null,
      automation: {
        channels: whatsappChannels().status,
        dispatch: vendorEnabled(),
        reminders: vendorEnabled() && process.env.SUREWAY_AUTO_REMINDERS === 'true',
        replies: process.env.SUREWAY_WHATSAPP_REPLIES === 'true' && !!process.env.WHATSAPP_APP_SECRET &&
          !!process.env.WHATSAPP_TEMPLATE_NAME && !!process.env.WHATSAPP_TOKEN && !!whatsappChannels().messagingId
      },
      liveQuestionAvailable: config?.mode === 'hosted', driveTestAvailable: !!drive.config, driveTestSetupMessage: drive.message }, { headers });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('agent:sandbox');
    const config = operationsAgentConfig();
    if (!config) return Response.json({ error: 'The OpenAI sandbox is disabled or not configured.' }, { status: 503, headers });
    const length = Number(request.headers.get('content-length'));
    if (length > 4096) return Response.json({ error: 'Question is too long.' }, { status: 413, headers });
    await limit(request, 'agent-sandbox-' + staff.id, 5);
    const body = await request.text();
    if (Buffer.byteLength(body) > 4096) return Response.json({ error: 'Question is too long.' }, { status: 413, headers });
    const parsed = input.safeParse(JSON.parse(body));
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0].message }, { status: 400, headers });
    try {
      const result = config.mode === 'hosted'
        ? await runHostedAgent(`${sandboxContext}\n\nStaff question: ${parsed.data.question}`, config)
        : await answerOperationsQuestion(parsed.data.question, config);
      console.info('agent_sandbox_run', { actor: staff.id, mode: config.mode, usage: result.usage, outcome: 'completed' });
      return Response.json(result, { headers });
    } catch (error) {
      console.warn('agent_sandbox_run', { actor: staff.id, mode: config.mode, outcome: 'failed' });
      return Response.json({
        error: error instanceof HostedAgentError ? error.message : 'OpenAI could not complete the sandbox run. Check the project configuration.'
      }, { status: 502, headers });
    }
  } catch (error) {
    return failure(error);
  }
}
