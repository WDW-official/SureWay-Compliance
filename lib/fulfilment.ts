import { whatsappChannels } from '@/lib/whatsapp-channels';
import { correctionApproved } from './vendor-correction';
import { supportReply } from './agent-replies';
import 'server-only';
import type { Db, Document } from 'mongodb';
import { hash, randomToken } from './server';
import { verificationReport } from './order-verification';
import { orderPaymentMode } from './payment-mode';
import { refundPausesFulfillment } from './refunds';
import { vendorServices, type Assignment, type Vendor } from './verification';
import { releasedDocuments, type OrderDocument } from './document-release';
import type { StoredFile } from './files';

export type DeliveryTask = {
  kind: 'vendor' | 'correction' | 'release' | 'reminder' | 'reply';
  originalKey?: string;
  scheduled?: boolean;
  reference: string;
  dispatchId?: string;
  service?: string;
  documentId?: string;
  reviewId?: string;
};

export function liveOrder(order: Document) {
  return order.verification?.state !== 'held' && orderPaymentMode(order) === 'live' && !!order.paidAt && !!order.paystackTransactionId &&
    order.status !== 'payment_pending' && order.status !== 'cancelled' &&
    order.correction?.state !== 'requested' && !refundPausesFulfillment(order.refund, order.total);
}

export function vendorEnabled() {
  return process.env.SUREWAY_VENDOR_DISPATCH === 'true' && !!process.env.WHATSAPP_VENDOR_TEMPLATE_NAME &&
    !!process.env.WHATSAPP_TOKEN && !!process.env.WHATSAPP_APP_SECRET && !!whatsappChannels().messagingId &&
    !!process.env.GOOGLE_DRIVE_VENDOR_FOLDER_ID && process.env.GOOGLE_DRIVE_VENDOR_FOLDER_ID !== process.env.GOOGLE_DRIVE_FOLDER_ID;
}

export function vendorFiles(order: Document, service: string): StoredFile[] {
  const kinds = ['vehicle-licence'];
  if (service === 'speed-limiter' && order.requests?.[service] === 'renewal') kinds.push('previous-speed-limiter');
  if (service === order.insurance?.kind && order.requests?.insurance === 'renewal') kinds.push('previous-' + service);
  return (order.uploads ?? []).filter((file: Document) => kinds.includes(file.documentType));
}

export function assignedVendor(order: Document, task: DeliveryTask, vendor?: Vendor | null) {
  const assignment = order.verification?.assignments?.find((a: Assignment) => a.service === task.service);
  return !!(assignment && vendor?.active && vendor.id === assignment.vendorId && vendor.revision === assignment.revision &&
    vendor.services.includes(assignment.service) && liveOrder(order) && ['paid','processing'].includes(order.status) &&
    order.verification.state === 'approved' && order.dispatch?.id === task.dispatchId && order.dispatch?.paymentMode === 'live' &&
    order.verification.fingerprint === verificationReport(order).fingerprint);
}

export async function vendorForTask(database: Db, order: Document, task: DeliveryTask) {
  const assignment = order.verification?.assignments?.find((a: Assignment) => a.service === task.service);
  if (!assignment) return null;
  const vendor = await database.collection<Vendor>('vendors').findOne({ id: assignment.vendorId });
  return assignedVendor(order, task, vendor) ? vendor : null;
}

export function deliveryFor(order: Document, task: DeliveryTask) {
  const files: OrderDocument[] = order.documents ?? [];
  const file = files.find(f => (f.id ?? hash(f.publicId)) === task.documentId);
  if (!liveOrder(order) || !file?.release || file.review?.id !== task.reviewId ||
      !releasedDocuments([file], order.email).length || file.renewal?.state === 'superseded') return null;
  const channel = file.release.channel ?? 'email';
  if (channel !== 'email' && (!file.release.phone || file.release.phone !== order.phone)) return null;
  return { to: channel === 'whatsapp' ? '' : order.email, phone: channel === 'email' ? undefined : order.phone, files: [file] };
}

export function waitingForVendor(order: Document, job: Document, now = new Date()) {
  const task = job.task;
  if (!task || !['vendor','correction'].includes(task.kind) || !task.service ||
      task.reference !== order.reference || task.dispatchId !== order.dispatch?.id ||
      job.status !== 'sent' || !job.whatsappSent || job.whatsappStatus === 'failed' ||
      !(job.followUpAt instanceof Date) || job.followUpAt > now) return false;
  const files: OrderDocument[] = (order.documents ?? []).filter((f: OrderDocument) =>
    (f.vendor?.service ?? f.service) === task.service || (!f.service && !f.vendor));
  if (task.kind === 'vendor') return files.length === 0;
  const previous = files.find(f => f.id === task.documentId);
  return !!previous?.vendor && correctionApproved(order, previous) && previous.review?.state === 'rejected' && previous.review.id === task.reviewId &&
    files.every(f => f.vendor && f.vendor.version <= previous.vendor!.version);
}

// Resolve recipients and attachments again immediately before every attempt.
export async function resolveTask(database: Db, task: DeliveryTask, code: string) {
  const order = await database.collection('orders').findOne({ reference: task.reference });
  if (!order || !liveOrder(order)) return null;
  if (task.kind === 'reply') return supportReply(order, task);
  if (task.kind === 'release') {
    const recipient = deliveryFor(order, task);
    return recipient && { ...recipient, text: `Your approved document for ${task.reference} is ready. Track your order at ${process.env.APP_URL}.` };
  }
  if (!vendorEnabled()) throw new Error('Vendor delivery is disabled or incomplete.');
  const vendor = await vendorForTask(database, order, task);
  if (!vendor) return null;
  const service = task.service!;
  const name = vendorServices.find(item => item.id === service)?.name;
  if (task.kind === 'reminder') {
    if (!task.originalKey || (task.scheduled && process.env.SUREWAY_AUTO_REMINDERS !== 'true')) return null;
    const original = await database.collection('notification_jobs').findOne({ key: task.originalKey });
    if (!original || !waitingForVendor(order, original) || original.task.service !== service ||
        vendor.whatsapp !== '+' + original.recipient) return null;
    return { to: '', phone: vendor.whatsapp, files: [],
      text: `Follow-up for ${task.reference} · ${name}. Please reply with the outstanding file or include ${code} in the caption.` };
  }
  const request = order.requests?.[service === order.insurance?.kind ? 'insurance' : service];
  const previous = ((order.documents ?? []) as OrderDocument[]).find(f => f.id === task.documentId);
  if (task.kind === 'correction' && order.documents.some((f: OrderDocument) => f.vendor?.service === service && (f.vendor?.version ?? 0) > (previous?.vendor?.version ?? 0))) return null;
  if (task.kind === 'correction' && (previous?.review?.state !== 'rejected' ||
    !correctionApproved(order, previous) || previous.review.id !== task.reviewId || previous.vendor?.service !== service || previous.vendor.vendorId !== vendor.id)) return null;
  const text = [task.reference, name, request, order.plate, order.make, order.colour, order.vehicleType, order.vehicleUse,
    service === 'comprehensive' ? `Value NGN ${order.insurance.vehicleValue}. Combine the certificate and policy in one PDF.` : '',
    task.kind === 'correction' ? `Correction requested: ${previous?.review?.note}` : '',
    `Reply directly with the completed file or include ${code} in the caption.`].filter(Boolean).join(' · ');
  return { to: '', phone: vendor.whatsapp, text, turnaroundDays: vendor.turnaroundDays, files: task.kind === 'correction' ? [] : vendorFiles(order, service) };
}

export async function stageFulfilment(database: Db, order: Document) {
  if (!liveOrder(order)) return;
  const jobs = database.collection('notification_jobs');
  const reference = order.reference;
  const dispatchId = order.dispatch?.id;
  const now = new Date();
  async function add(task: DeliveryTask, subject: string, channel?: 'email' | 'whatsapp' | 'both') {
    const key = 'fulfil-' + hash(JSON.stringify(task));
    const code = 'SW-R-' + randomToken().slice(0, 20).toUpperCase();
    await jobs.updateOne({ key }, { $setOnInsert: {
      key, task, code, subject, createdAt: now, attempts: 0, status: 'pending', files: [],
      emailSent: task.kind !== 'release' || channel === 'whatsapp',
      whatsappSent: task.kind === 'release' && channel === 'email'
    } }, { upsert: true });
  }
  if (order.dispatch?.state === 'ready' && order.dispatch.automatic && order.verification?.state === 'approved') {
    for (const { service } of order.verification.assignments) {
      await add({ kind: 'vendor', reference, dispatchId, service }, 'SureWay processing request');
    }
  }
  for (const file of order.documents as OrderDocument[]) {
    if (file.release?.channel && file.review?.state === 'approved') {
      await add({ kind: 'release', reference, documentId: file.id ?? hash(file.publicId), reviewId: file.review.id },
        `SureWay document ready · ${reference}`, file.release.channel);
    } else if (file.vendor && file.review?.state === 'rejected' && correctionApproved(order, file)) {
      await add({ kind: 'correction', reference, dispatchId, service: file.vendor.service, documentId: file.id, reviewId: file.review.id },
        'SureWay document correction');
    }
  }
  await database.collection('orders').updateOne({ _id: order._id, fulfillmentRevision: order.fulfillmentRevision ?? null }, {
    $unset: { outboundPending: '' },
    ...(order.dispatch?.automatic && order.dispatch.state === 'ready' && { $set: { 'dispatch.state': 'queued' } })
  });
}

export async function processFulfilment(database: Db) {
  const team = process.env.TEAM_EMAIL;
  if (team) {
    const jobs = database.collection('notification_jobs');
    const failures = await jobs.find({ task: { $exists: true }, status: { $in: ['failed', 'blocked'] }, escalatedAt: null }).limit(20).toArray();
    for (const job of failures) {
      const key = 'alert-' + job.key + '-' + (job.retries ?? 0);
      await jobs.updateOne({ key }, { $setOnInsert: {
        key, to: team, subject: 'SureWay · Delivery needs attention · ' + job.task.reference,
        text: `Review the ${job.task.kind} delivery in Communications.\n${process.env.APP_URL}/admin#order=${job.task.reference}`,
        emailSent: false, whatsappSent: true, files: [], attempts: 0, status: 'pending', createdAt: new Date()
      } }, { upsert: true });
      await jobs.updateOne({ _id: job._id, status: job.status }, { $set: { escalatedAt: new Date() } });
    }
    const pending = await database.collection('orders').find({ vendorReviewPending: true }).limit(20).toArray();
    for (const order of pending) {
      for (const file of (order.documents as OrderDocument[]).filter(f => f.vendor && !f.review)) {
        const key = 'vendor-review-' + file.id;
        await database.collection('notification_jobs').updateOne({ key }, { $setOnInsert: {
          key, to: team, subject: 'SureWay · Vendor document awaiting review · ' + order.reference,
          text: `Review ${file.name} in the staff workspace.\n${process.env.APP_URL}/admin#order=${order.reference}`,
          emailSent: false, whatsappSent: true, files: [], attempts: 0, status: 'pending', createdAt: new Date()
        } }, { upsert: true });
      }
      await database.collection('orders').updateOne({ _id: order._id, fulfillmentRevision: order.fulfillmentRevision }, { $unset: { vendorReviewPending: '' } });
    }
  }
  const orders = await database.collection('orders').find({ outboundPending: true, 'refund.status': { $nin: ['submitting','pending','needs-attention'] }, status: { $nin: ['cancelled','payment_pending'] },
    'correction.state': { $ne: 'requested' } }).sort({ updatedAt: 1 }).limit(20).toArray();
  const results = await Promise.allSettled(orders.map(order => stageFulfilment(database, order)));
  return { processed: results.length, failed: results.filter(r => r.status === 'rejected').length };
}
