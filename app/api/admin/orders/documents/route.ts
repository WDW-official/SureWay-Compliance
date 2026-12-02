import { z } from 'zod';
import { db, failure, hash, randomToken, sameOrigin } from '@/lib/server';
import { lagosDayStart, retailOrders } from '@/lib/admin-orders';
import { requireStaff } from '@/lib/staff';
import { releasedDocuments, type OrderDocument } from '@/lib/document-release';
import { refundPausesFulfillment } from '@/lib/refunds';
import { queue } from '@/lib/notifications';

const target = { reference: z.string().max(120), documentId: z.string().max(120) };
const action = z.discriminatedUnion('action', [
  z.object({ ...target, action: z.enum(['approve', 'reject']), note: z.string().trim().min(3).max(500) }),
  z.object({ ...target, action: z.literal('release'), reviewId: z.string(), email: z.string().trim().toLowerCase().pipe(z.email()), recipientConfirmed: z.literal(true) }),
  z.object({ ...target, action: z.literal('record-renewal'), documentType: z.string().min(1).max(60),
    state: z.enum(['current', 'superseded', 'no-expiry']), expiryDate: z.string().max(10).nullable(),
    detailsConfirmed: z.literal(true) })
]);

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const operator = await requireStaff();
    const parsed = action.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: 'Check the document details and confirm the requested action.' }, { status: 400 });
    const input = parsed.data;
    const permission = input.action === 'release' ? 'documents:release' : 'documents:review';
    if (operator.bootstrap || !operator.permissions.includes(permission)) throw new Error('Forbidden');
    const orders = (await db()).collection('orders');
    const order = await orders.findOne({ ...retailOrders, reference: input.reference });
    const files: OrderDocument[] = order?.documents ?? [];
    const file = files.find(entry => (entry.id ?? hash(entry.publicId)) === input.documentId);
    if (!order || !file) return Response.json({ error: 'Order document not found.' }, { status: 404 });
    const conflict = (error: string) => Response.json({ error }, { status: 409 });
    if (order.status === 'cancelled' || !order.paidAt || !order.paystackTransactionId || refundPausesFulfillment(order.refund, order.total)) {
      return conflict('This order cannot release documents while payment or fulfilment is on hold.');
    }
    const now = new Date();
    if (input.action === 'release') {
      if (file.review?.state !== 'approved') return conflict('QA must approve this version before it can be released.');
      if (file.review.id !== input.reviewId) return conflict('The QA decision changed. Refresh before releasing.');
      if (input.email !== order.email) return conflict('The verified recipient must match the order email.');
      if (file.release && !releasedDocuments([file], input.email).length) return conflict('This version was already released to a different recipient.');
      file.release ??= { email: input.email, by: operator.id, at: now };
    } else if (input.action === 'record-renewal') {
      if (!releasedDocuments([file], order.email).length) return conflict('Only an approved, released version can enter the renewal register.');
      if (!(order.services ?? []).includes(input.documentType) && !(order.insurance && input.documentType === 'insurance')) {
        return Response.json({ error: 'Choose a document type from this order.' }, { status: 400 });
      }
      if (input.expiryDate) lagosDayStart(input.expiryDate);
      if (file.renewal) (file.renewalHistory ??= []).push(file.renewal);
      file.renewal = {
        documentType: input.documentType, state: input.state,
        expiryDate: input.state === 'no-expiry' ? null : input.expiryDate || null,
        verifiedBy: operator.id, verifiedAt: now
      };
    } else {
      if (file.release) return conflict('A released version cannot be changed. Upload a replacement for review.');
      if (file.review) (file.reviewHistory ??= []).push(file.review);
      file.review = { id: randomToken(), state: input.action === 'approve' ? 'approved' : 'rejected', by: operator.id, at: now, note: input.note };
    }
    const saved = await orders.updateOne({ _id: order._id, status: order.status, fulfillmentRevision: order.fulfillmentRevision ?? null }, {
      $set: { documents: files, updatedAt: now }, $inc: { fulfillmentRevision: 1 }
    });
    if (!saved.matchedCount) return conflict('The order changed. Refresh the document before trying again.');
    if (input.action === 'release' && !order.testCheckout) {
      await queue(`release-${input.reference}-${input.documentId}`, input.email,
        `SureWay: document available · ${input.reference}`,
        `An approved document is available for your order ${input.reference}. Track it at ${process.env.APP_URL}.`,
        undefined, [file]);
    }
    return Response.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
