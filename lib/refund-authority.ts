import 'server-only';
import type { Document } from 'mongodb';
import { hash } from './server';
import { orderPaymentMode } from './payment-mode';

export function refundScope(order: Document) {
  return hash(JSON.stringify([order.reference, order.status, order.fulfillmentRevision ?? 0, order.total,
    orderPaymentMode(order), order.paidAt, order.paystackTransactionId, order.cancelledAt]));
}

// Prevent a stale review screen from invalidating a newer management decision.
export function reviewScreenScope(order: Document) {
  return hash(JSON.stringify([refundScope(order), order.exceptionReview?.id, order.exceptionReview?.approval?.id]));
}

export function currentReview(order: Document) {
  const review = order.exceptionReview;
  return review?.by && review.by === process.env.SUREWAY_VICTORIA_STAFF_ID?.trim() &&
    review.scope === refundScope(order) ? review : null;
}

export function currentApproval(order: Document) {
  const review = currentReview(order);
  const approval = review?.approval;
  return approval?.by && approval.by !== review.by && approval.id && Number.isSafeInteger(approval.amountKobo) &&
    approval.amountKobo > 0 && approval.amountKobo <= Math.round(order.total * 100) ? approval : null;
}
