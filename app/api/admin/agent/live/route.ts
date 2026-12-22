import { confirmOperation } from '@/lib/agent-tools';
import { after } from 'next/server';
import { z } from 'zod';
import { processPaidReview } from '@/lib/b2c-agent-pilot';
import { HostedAgentError } from '@/lib/openai-hosted-agent';
import { askLiveOperations, confirmLiveOrderReview, liveQuestionSource } from '@/lib/openai-live-operations';
import { db, failure, limit, sameOrigin } from '@/lib/server';
import { requireStaff } from '@/lib/staff';

export const maxDuration = 130;
const headers = { 'Cache-Control': 'no-store' };
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('ask'), source: liveQuestionSource,
    question: z.string().trim().min(1).max(800).refine(text => !/\bsk[-_][\w-]{12,}|[\w.%+-]+@[\w.-]+\.[A-Z]{2,}/i.test(text)) }),
  z.strictObject({ action: z.enum(['confirm-review', 'confirm-operation']), token: z.string().min(1).max(2000) })
]);

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('agent:sandbox');
    if (Number(request.headers.get('content-length')) > 4096) return Response.json({ error: 'Request is too long.' }, { status: 413, headers });
    await limit(request, 'agent-live-' + staff.id, 5, 5000);
    const raw = await request.text();
    if (Buffer.byteLength(raw) > 4096) return Response.json({ error: 'Request is too long.' }, { status: 413, headers });
    const parsed = input.safeParse(JSON.parse(raw));
    if (!parsed.success) return Response.json({ error: 'Enter a valid question without email addresses or API keys, or confirm a proposed review.' }, { status: 400, headers });
    try {
      if (parsed.data.action === 'ask') {
        const result = await askLiveOperations(parsed.data.question, parsed.data.source, staff.id);
        console.info('agent_live_question', { actor: staff.id, source: parsed.data.source, proposedAction: !!result.proposal });
        return Response.json(result, { headers });
      }
      if (!staff.permissions.includes('orders:write')) return Response.json({ error: 'Forbidden' }, { status: 403, headers });
      if (parsed.data.action === 'confirm-operation') {
        const result = await confirmOperation(await db(), parsed.data.token, staff);
        console.info('agent_operation_queued', { actor: staff.id, reference: result.reference, tool: result.tool });
        return Response.json(result, { headers, status: 202 });
      }
      const reference = await confirmLiveOrderReview(parsed.data.token, staff.id);
      after(async () => {
        try { await processPaidReview(reference); }
        catch { console.warn('Confirmed live agent review could not finish.'); }
      });
      console.info('agent_live_review_queued', { actor: staff.id, reference });
      return Response.json({ reference, queued: true }, { headers, status: 202 });
    } catch (error) {
      return Response.json({ error: error instanceof HostedAgentError ? error.message : 'Could not complete the live agent request.' }, {
        status: error instanceof HostedAgentError ? error.status : 502, headers
      });
    }
  } catch (error) {
    return failure(error);
  }
}
