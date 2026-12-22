import { retryDelivery } from '@/lib/retry-delivery';
import { z } from 'zod';
import { db, failure, sameOrigin } from '@/lib/server';
import { requireStaff } from '@/lib/staff';
import type { WhatsAppEvent } from '@/lib/whatsapp-events';
import { vendorEnabled } from '@/lib/fulfilment';

async function operator() {
  const staff = await requireStaff('orders:read');
  if (!staff.permissions.includes('orders:approve') && !staff.permissions.includes('orders:write')) throw new Error('Forbidden');
  return staff;
}

export async function GET() {
  try {
    await operator();
    const database = await db();
    const [events, jobs] = await Promise.all([
      database.collection<WhatsAppEvent>('whatsapp_events').find({ type: { $in: ['return', 'support'] }, state: 'review' }, {
        projection: { sender: 1, query: 1, reason: 1, code: 1, reference: 1, service: 1, createdAt: 1, mediaId: 1 }
      }).sort({ createdAt: -1 }).limit(100).toArray(),
      database.collection('notification_jobs').find({ task: { $exists: true } }, {
        projection: { _id: 0, key: 1, code: 1, task: 1, subject: 1, status: 1, lastError: 1, attempts: 1, whatsappStatus: 1, createdAt: 1 }
      }).sort({ status: 1, createdAt: -1 }).limit(100).toArray()
    ]);
    return Response.json({ enabled: vendorEnabled(), events, jobs }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return failure(error); }
}

const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('retry'), key: z.string().regex(/^fulfil-[a-f0-9]{64}$/) }),
  z.strictObject({ action: z.literal('dismiss'), id: z.string().length(64) }),
  z.strictObject({ action: z.literal('match'), id: z.string().length(64), code: z.string().trim().toUpperCase().regex(/^SW-R-[0-9A-F]{20}$/) })
]);

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const staff = await operator();
    const result = action.safeParse(await request.json());
    if (!result.success) return Response.json({ error: 'Check the return code or action.' }, { status: 400 });
    const input = result.data;
    const database = await db();
    const jobs = database.collection('notification_jobs');
    const events = database.collection<WhatsAppEvent>('whatsapp_events');
    const audit = { at: new Date(), by: staff.id, action: input.action };
    let saved;
    if (input.action === 'retry') {
      const job = await jobs.findOne({ key: input.key, status: 'failed', task: { $exists: true } });
      if (!job) return Response.json({ error: 'Delivery is no longer awaiting retry.' }, { status: 409 });
      saved = await retryDelivery(jobs, job, audit);
    } else {
      const event = await events.findOne({ _id: input.id, state: 'review' });
      if (!event) return Response.json({ error: 'Return already handled.' }, { status: 409 });
      if (input.action === 'match' && (!event.mediaId || !await jobs.findOne({
        code: input.code, recipient: event.sender, whatsappSent: true, 'task.kind': { $in: ['vendor','correction','reminder'] },
        ...(event.replyTo && { messageId: event.replyTo })
      }))) return Response.json({ error: 'The code and sender must match the original dispatch.' }, { status: 409 });
      saved = await events.updateOne({ _id: event._id, state: 'review' }, {
        $set: input.action === 'dismiss' ? { state: 'done' } : { state: 'pending', attempts: 0, code: input.code },
        $push: { history: audit } as never
      });
    }
    return Response.json({ saved: !!saved.modifiedCount }, { status: saved.modifiedCount ? 200 : 409 });
  } catch (error) { return failure(error); }
}
