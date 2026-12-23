import { isVictoria } from '@/lib/victoria';
import { currentReview, currentApproval, refundScope, reviewScreenScope } from '@/lib/refund-authority';
import { requireStaff } from '@/lib/staff';
import { z } from 'zod';
import { paystack } from '@/lib/paystack';
import { retailOrders } from '@/lib/admin-orders';
import { db, failure, limit, randomToken, requireCheckout, sameOrigin } from '@/lib/server';
import { orderPaymentMode } from '@/lib/payment-mode';

const reference = z.string().regex(/^SW-[A-F0-9]{16}$/);
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('refresh'), reference }),
  z.object({
    action: z.literal('approve'),
    reviewId: z.string().length(48),
    reference,
    reason: z.string().trim().min(10).max(250),
    amountKobo: z.number().int().positive()
  }),
  z.object({ action: z.literal('review'), reference, scope: z.string().length(64), confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal('refund'), reference, approvalId: z.string().length(48), confirmed: z.literal(true) })
]);

type ProviderRefund = {
  id: number;
  transaction: number | { id: number };
  amount: number;
  currency: string;
  status: string;
};

function providerDetails(refund: ProviderRefund) {
  return {
    'refund.providerId': refund.id,
    'refund.status': ['processed', 'failed', 'needs-attention'].includes(refund.status) ? refund.status : 'pending',
    'refund.checkedAt': new Date()
  };
}

function matchesRefund(refund: ProviderRefund, transactionId: string, amountKobo: number) {
  const transaction = typeof refund.transaction === 'object' ? refund.transaction?.id : refund.transaction;
  return String(transaction) === transactionId && refund.currency === 'NGN' && refund.amount === amountKobo;
}

export async function POST(request: Request) {
  const response = await handle(request);
  if (!response.ok) console.warn('staff_operation_error', {
    area: 'refund', status: response.status, at: new Date().toISOString()
  });
  return response;
}

async function handle(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('orders:read');
    await limit(request, 'admin-refund', 12);

    const parsed = requestSchema.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: 'Enter a valid refund amount and a reason of 10 to 250 characters.' }, { status: 400 });

    const input = parsed.data;
    if (input.action === 'review' ? !isVictoria(staff) : input.action === 'approve' ?
      !staff.permissions.includes('orders:approve') : !staff.permissions.includes('refunds')) throw new Error('Forbidden');
    const orders = (await db()).collection('orders');
    const order = await orders.findOne({ ...retailOrders, reference: input.reference });
    if (!order) return Response.json({ error: 'Order not found.' }, { status: 404 });
    const changed = () => Response.json({ error: 'Review the current order and authorisation before proceeding.' }, { status: 409 });
    const match = { _id: order._id, status: order.status, refund: null, total: order.total,
      paystackTransactionId: order.paystackTransactionId ?? null, paidAt: order.paidAt ?? null,
      paymentMode: order.paymentMode ?? null, fulfillmentRevision: order.fulfillmentRevision ?? null,
      'exceptionReview.id': order.exceptionReview?.id ?? null, 'exceptionReview.approval.id': order.exceptionReview?.approval?.id ?? null };
    if (input.action === 'review') {
      if (order.refund || (order.status !== 'cancelled' && !order.paidAt) || input.scope !== reviewScreenScope(order)) return changed();
      const review = { scope: refundScope(order), id: randomToken(), by: staff.id, at: new Date() };
      const result = await orders.updateOne(match, { $set: { exceptionReview: review },
        $push: { financeAudit: { action: 'review', ...review } } as never });
      return result.matchedCount ? Response.json({ saved: true }) : changed();
    }
    if (orderPaymentMode(order) !== requireCheckout()) {
      return Response.json({ error: 'This refund requires the Paystack key for the mode in which the order was paid.' }, { status: 409 });
    }
    if (!order.paidAt || !order.paystackTransactionId) {
      return Response.json({ error: 'Refunds require a verified Paystack payment.' }, { status: 409 });
    }

    const review = currentReview(order);
    if (input.action === 'approve') {
      if (order.refund || !review || review.id !== input.reviewId || review.approval || review.by === staff.id) return changed();
      if (input.amountKobo > Math.round(order.total * 100)) {
        return Response.json({ error: 'The refund amount exceeds the amount paid.' }, { status: 400 });
      }
      const approval = { id: randomToken(), amountKobo: input.amountKobo, reason: input.reason, by: staff.id, at: new Date() };
      const result = await orders.updateOne(match, { $set: { 'exceptionReview.approval': approval },
        $push: { financeAudit: { action: 'approve', reviewId: review.id, ...approval } } as never });
      return result.matchedCount ? Response.json({ saved: true }) : changed();
    }
    if (input.action === 'refund') {
      const approval = currentApproval(order);
      if (!approval || approval.id !== input.approvalId || [approval.by, review.by].includes(staff.id)) return changed();
      const refund = {
        reference: `REFUND-${input.reference}`,
        status: 'submitting',
        amountKobo: approval.amountKobo,
        reason: approval.reason,
        approvalId: approval.id,
        requestedAt: new Date(),
        requestedBy: staff.id
      };
      const claimed = await orders.updateOne(
        match,
        { $set: { refund }, $inc: { fulfillmentRevision: 1 } }
      );
      if (!claimed.matchedCount) {
        return Response.json({ error: 'This order changed or already has a refund. Refresh its status before taking further action.' }, { status: 409 });
      }

      try {
        const result: ProviderRefund = await paystack('/refund', {
          transaction: order.paystackTransactionId,
          amount: refund.amountKobo,
          currency: 'NGN',
          merchant_note: refund.reason,
          reference: refund.reference
        });
        if (!matchesRefund(result, order.paystackTransactionId, refund.amountKobo)) {
          throw new Error('Unexpected Paystack refund details.');
        }
        const changes = providerDetails(result);
        await orders.updateOne(
          { _id: order._id, 'refund.reference': refund.reference, 'refund.status': 'submitting' },
          { $set: changes }
        );
      } catch {
        return Response.json({
          refund,
          error: 'Paystack did not confirm the request. Check the refund status or reconcile it in Paystack before taking further action.'
        }, { status: 502 });
      }
    } else {
      if (!order.refund) return Response.json({ error: 'No refund has been requested.' }, { status: 409 });
      if (order.refund.status !== 'processed') {
        const filters = new URLSearchParams({ reference: order.refund.reference, transaction: order.paystackTransactionId });
        const results: ProviderRefund[] = await paystack('/refund?' + filters.toString());
        const result = results.find(item => matchesRefund(item, order.paystackTransactionId, order.refund.amountKobo));
        if (!result) return Response.json({ error: 'Paystack has no matching refund yet. Check the reference in the Paystack dashboard.' }, { status: 409 });
        await orders.updateOne(
          { _id: order._id, 'refund.reference': order.refund.reference, 'refund.status': order.refund.status },
          { $set: providerDetails(result) }
        );
      }
    }

    const updated = await orders.findOne({ _id: order._id }, { projection: { refund: 1 } });
    return Response.json({ refund: updated?.refund });
  } catch (error) {
    return failure(error);
  }
}
