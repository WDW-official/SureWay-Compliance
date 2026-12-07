import 'server-only';
import { db, requireCheckout } from './server';
import { notifyPaid } from './notifications';
import { after } from 'next/server';
import { newPaidReview, paidReviewConfig, processPaidReview } from './b2c-agent-pilot';
import type { Collection, Document } from 'mongodb';
import { orderPaymentMode, type PaymentMode } from './payment-mode';
export async function paystack(path: string, body?: unknown) {
  const response = await fetch(`https://api.paystack.co${path}`, {
    method: body ? 'POST' : 'GET',
    signal: AbortSignal.timeout(20000),
    headers: {
      Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY?.trim()}`,
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store'
  });
  const json = await response.json();
  if (!response.ok || !json.status) throw new Error('Payment service is temporarily unavailable. Please try again.');
  return json.data;
}
export async function settle(data: Record<string, unknown>, checkout = requireCheckout()) {
  const orders = (await db()).collection('orders');
  const { order, review } = await recordVerifiedPayment(orders, data, checkout, paidReviewConfig()?.paymentMode === checkout);
  if (order.status !== 'cancelled') {
    if (review && order.status === 'paid' && order.aiReview?.state === 'queued') {
      const reference = order.reference;
      after(async () => {
        try { await processPaidReview(reference); }
        catch { console.warn('B2C order assessment could not finish'); }
      });
    }
    await notifyPaid(order);
  }
  return { reference: order.reference, status: order.status };
}

export async function recordVerifiedPayment(
  orders: Pick<Collection<Document>, 'findOne' | 'findOneAndUpdate' | 'updateOne'>,
  data: Record<string, unknown>, checkout: PaymentMode, reviewEnabled: boolean
) {
  if (data.status !== 'success' || data.currency !== 'NGN') throw new Error('Payment has not been completed.');
  if (typeof data.reference !== 'string' || !/^SW-[A-F0-9]{16}$/.test(data.reference) ||
      (typeof data.id !== 'number' && typeof data.id !== 'string') || !/^[1-9]\d{0,29}$/.test(String(data.id))) {
    throw new Error('Invalid payment confirmation.');
  }
  if (data.domain !== checkout) throw new Error('Invalid Paystack payment mode.');
  let order = await orders.findOne({
    reference: data.reference
  });
  if (!order || Number(data.amount) !== Math.round(order.total * 100)) throw new Error('Payment amount does not match this order.');
  if (orderPaymentMode(order) !== checkout) throw new Error('Invalid payment mode for this order.');
  const paidAt = new Date();
  const payment = { paidAt, updatedAt: paidAt, paystackTransactionId: String(data.id) };
  const review = reviewEnabled && order.customerType === 'b2c';
  if (order.status === 'payment_pending') {
    order = await orders.findOneAndUpdate(
      { _id: order._id, status: 'payment_pending' },
      { $set: {
        status: 'paid', paymentMode: checkout, ...payment,
        ...(!order.submissionState && !order.driveFolderId && { submissionState: 'pending', submissionAttempts: 0 }),
        ...(review && { aiReview: newPaidReview(order.createdAt, paidAt) })
      } },
      { returnDocument: 'after' }
    ) ?? await orders.findOne({ _id: order._id });
    if (!order) throw new Error('Order not found');
  }
  if (order.status === 'cancelled') {
    await orders.updateOne(
      { _id: order._id, status: 'cancelled', paidAt: null },
      { $set: payment }
    );
  }
  return { order, review };
}
