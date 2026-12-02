import type { Document, Filter } from 'mongodb';

export const retailOrders: Filter<Document> = {
  reference: { $type: 'string' },
  customerType: { $in: [null, 'b2c'] }
};

export const orderViews = {
  all: 'Total orders',
  awaitingPayment: 'Awaiting payment',
  paid: 'Paid, awaiting processing',
  processing: 'In fulfilment',
  completed: 'Completed',
  cancelled: 'Cancelled',
  qaExceptions: 'Rejected document versions'
} as const;
export type OrderView = keyof typeof orderViews;

const verified = { paidAt: { $type: 'date' }, paystackTransactionId: { $type: 'string', $ne: '' } };
export const orderViewFilters: Record<OrderView, Filter<Document>> = {
  all: {},
  awaitingPayment: { status: 'payment_pending' },
  paid: { status: 'paid', ...verified },
  processing: { status: { $in: ['processing', 'soft_copies_ready', 'ready_for_collection', 'out_for_delivery'] } },
  completed: { status: 'completed' },
  cancelled: { status: 'cancelled' },
  qaExceptions: { 'documents.review.state': 'rejected' }
};

export function lagosDayStart(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Enter a valid date.');
  const midnightUtc = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(midnightUtc.getTime()) || midnightUtc.toISOString().slice(0, 10) !== value) {
    throw new Error('Enter a valid date.');
  }
  return new Date(midnightUtc.getTime() - 3600000);
}

