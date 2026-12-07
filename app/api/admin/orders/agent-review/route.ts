import { after } from 'next/server';
import { z } from 'zod';
import { requireStaff } from '@/lib/staff';
import { failure, limit, sameOrigin } from '@/lib/server';
import { paidReviewConfig, processPaidReview, reviewPilotOrder } from '@/lib/b2c-agent-pilot';

export const maxDuration = 130;
const input = z.strictObject({
  reference: z.string().regex(/^SW-[A-F0-9]{16}$/),
  runId: z.string().regex(/^[a-f0-9]{48}$/),
  decision: z.enum(['accept', 'dismiss', 'retry'])
});

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('agent:sandbox');
    const config = paidReviewConfig();
    if (!config) return Response.json({ error: 'AI order review is unavailable.' }, { status: 503 });
    const parsed = input.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: 'Choose a valid assessment and decision.' }, { status: 400 });
    await limit(request, 'b2c-agent-review-' + staff.id, 8);
    const { reference, runId, decision } = parsed.data;
    if (!await reviewPilotOrder(reference, runId, staff.id, decision, config.paymentMode)) {
      return Response.json({ error: 'The assessment is no longer available for this action. Refresh the order.' }, { status: 409 });
    }
    after(async () => {
      try { await processPaidReview(reference); }
      catch { console.warn('B2C assessment follow-up could not finish'); }
    });
    return Response.json({ ok: true }, { status: 202 });
  } catch (error) {
    return failure(error);
  }
}
