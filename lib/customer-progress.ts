import type { Document } from 'mongodb';
import { refundPausesFulfillment } from './refunds';
import { allServicesReleased, releasedDocuments } from './document-release';

export function trackingDocuments(order: Document) {
  if (!order.paidAt || !order.paystackTransactionId || ['cancelled', 'payment_pending'].includes(order.status) ||
      order.verification?.state === 'held' || order.correction?.state === 'requested' ||
      refundPausesFulfillment(order.refund, order.total)) return [];
  return releasedDocuments(order.documents, order.email).filter(file => file.renewal?.state !== 'superseded');
}

export function customerProgress(order: Document) {
  if (order.status === 'cancelled') return [];
  const completed = order.status === 'completed';
  const paid = !!order.paidAt && !!order.paystackTransactionId;
  const processing = paid && order.status !== 'paid';
  const assignments = order.verification?.assignments ?? [];
  const services = assignments.map((item: { service: string }) => item.service);
  const documents = order.documents ?? [];
  const ready = paid && allServicesReleased(trackingDocuments(order), order.email, services);
  const reviewing = documents.some((file: Document) => file.review?.state !== 'rejected');
  const verified = order.verification?.state === 'approved' && order.correction?.state !== 'requested';
  const steps = [
    { label: 'Order received', done: true },
    { label: 'Payment confirmed', done: paid },
    { label: 'Documents verified', done: paid && (verified || (!order.verification && processing && !order.correction)) },
    { label: 'Processing started', done: processing || reviewing },
    { label: 'Final document review', done: ready },
    { label: 'Documents ready', done: ready }
  ];
  if (order.services?.length) steps.push(order.delivery === 'delivery'
    ? { label: 'Out for delivery', done: completed || order.status === 'out_for_delivery' }
    : { label: 'Ready for collection', done: completed || order.status === 'ready_for_collection' });
  steps.push({ label: 'Completed', done: completed });
  return steps;
}
