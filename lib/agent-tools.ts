import 'server-only';
import type { Db, Document } from 'mongodb';
import { z } from 'zod';
import { hash, sign, unsign } from './server';
import { HostedAgentError } from './openai-hosted-agent';
import { eligibleForApproval, verificationReport } from './order-verification';
import { requiredPermitUploads, servicesForVehicle } from './catalog';
import { liveOrder, resolveTask, vendorEnabled, vendorForTask, waitingForVendor } from './fulfilment';
import { scheduleReminder } from './agent-followup';
import { retryDelivery } from './retry-delivery';
import { requestCorrection } from './request-correction';
import type { WhatsAppEvent } from './whatsapp-events';
import type { StaffSession } from './staff-permissions';
import type { OrderDocument } from './document-release';
import type { Vendor } from './verification';

type Tool = 'retry_return' | 'retry_delivery' | 'remind_vendor' | 'recover_archive' | 'request_correction' | 'dispatch';
export type Operation = { tool: Tool; description: string; job?: Document; event?: WhatsAppEvent; note?: string };

export function orderTools(order: Document, jobs: Document[], vendors: Vendor[], now = new Date()) {
  const actions: Operation[] = [];
  const report = verificationReport(order);
  const documents: OrderDocument[] = order.documents ?? [];
  const active = liveOrder(order) && order.paymentMode === 'live' && order.customerType === 'b2c';
  const automated = vendorEnabled();
  if (active && order.submissionState === 'pending' && order.submissionAttempts >= 10 &&
      (!order.submissionLockedUntil || order.submissionLockedUntil <= now)) {
    actions.push({ tool: 'recover_archive', description: 'Restart the Google Drive submission archive and customer sharing email' });
  }
  if (active && eligibleForApproval(order) && order.permitEvidenceVersion === 4 &&
      order.verification?.state !== 'approved' && report.missing.length) {
    const note = 'Please provide or confirm the following details in your application. ' + report.missing.join(', ') + '.';
    actions.push({ tool: 'request_correction', note, description: 'Email a private correction link and pause processing. ' + note });
  }
  if (active && automated && order.verification?.state === 'approved' && order.dispatch?.state === 'ready' &&
      !order.dispatch.automatic && !documents.length && !order.documentsCreatedAt &&
      !jobs.some(j => j.task.dispatchId === order.dispatch.id)) {
    actions.push({ tool: 'dispatch', description: 'Send all approved services to their assigned vendors via WhatsApp. ' +
      order.verification.assignments.map((a: Document) => a.service + ' → ' + a.vendorName).join(', ') });
  }
  const deliveries = jobs.map(job => {
    const task = job.task;
    const file = documents.find(f => task.documentId && (f.id ?? hash(f.publicId)) === task.documentId);
    const label = task.kind === 'reply' ? 'WhatsApp status or requirements' : task.kind === 'release' ? [file?.service ?? file?.vendor?.service, file?.release?.channel, file?.vendor?.version && 'v' + file.vendor.version].filter(Boolean).join(' ') :
      [task.service, order.verification?.assignments?.find((a: Document) => a.service === task.service)?.vendorName].filter(Boolean).join(' ');
    const overdue = active && !job.followUpHandledAt && waitingForVendor(order, job, now);
    if (active && job.status === 'failed' && (task.kind === 'reply' ? process.env.SUREWAY_WHATSAPP_REPLIES === 'true' && task.expiresAt > now : automated || task.kind === 'release')) {
      actions.push({ tool: 'retry_delivery', job, description: 'Retry failed ' + task.kind + ' delivery · ' + label + ' · ' + job.key.slice(-8) });
    }
    if (automated && overdue) actions.push({ tool: 'remind_vendor', job, description: 'Send an overdue WhatsApp reminder · ' + label });
    return { kind: task.kind, service: task.service, status: job.status, whatsapp: job.whatsappStatus,
      sentAt: job.sentAt, due: job.followUpAt, overdue };
  });
  return { actions, facts: {
    payment: { verified: !!order.paidAt && !!order.paystackTransactionId, refund: order.refund?.status, amountNGN: order.total },
    requirements: requiredPermitUploads(order.services ?? [], order.requests ?? {}, order.permitEvidenceVersion ?? 1, order.insurance),
    missing: report.missing, assessment: report.outcome, consentedFileAssessment: report.reviewedFiles,
    approval: order.verification?.state, correction: order.correction?.state, dispatch: order.dispatch?.state,
    archive: order.submissionState, archiveAttempts: order.submissionAttempts,
    services: report.services, use: order.vehicleUse, insurance: order.insurance?.kind,
    pricesNGN: servicesForVehicle(order.vehicleType, order.vehicleUse).map(({name,fee,charge}) => ({ name,fee,charge })),
    assignments: order.verification?.assignments?.map((a: Document) => ({ service: a.service, name: a.vendorName })),
    eligibleVendors: vendors.filter(v => v.active).map(v => ({ name: v.name, services: v.services, turnaroundDays: v.turnaroundDays })),
    documents: documents.map(f => ({ service: f.vendor?.service ?? f.service, version: f.vendor?.version,
      archived: !!f.vendor?.driveId, qa: f.review?.state, released: !!f.release, channel: f.release?.channel, renewal: f.renewal?.state })),
    deliveries
  } };
}

export async function loadTools(database: Db, order: Document) {
  const [returns, jobs, vendors] = await Promise.all([
    database.collection<WhatsAppEvent>('whatsapp_events').find({ type: 'return', state: 'review', reference: order.reference,
      attempts: { $gte: 4 }, mediaId: { $type: 'string' } }).sort({ createdAt: -1 }).limit(20).toArray(),
    database.collection('notification_jobs').find({ 'task.reference': order.reference }).sort({ createdAt: -1 }).limit(60).toArray(),
    database.collection<Vendor>('vendors').find({ active: true, services: { $in: verificationReport(order).services } },
      { projection: { name: 1, services: 1, turnaroundDays: 1, active: 1 } }).sort({ turnaroundDays: 1 }).limit(30).toArray()
  ]);
  const tools = orderTools(order, jobs, vendors);
  if (vendorEnabled() && liveOrder(order) && order.customerType === 'b2c' && order.paymentMode === 'live' &&
      order.verification?.state === 'approved') {
    for (const event of returns) {
      const matches = jobs.filter(j => j.whatsappSent && j.recipient === event.sender && j.task.service === event.service &&
        j.task.dispatchId === order.dispatch?.id && ['vendor','reminder','correction'].includes(j.task.kind) &&
        (event.replyTo || event.code) && (!event.replyTo || j.messageId === event.replyTo) && (!event.code || j.code === event.code));
      if (matches.length === 1) tools.actions.push({ tool: 'retry_return', event, job: matches[0],
        description: 'Retry vendor attachment checks and private Drive storage · ' + event.service + ' · ' + event._id.slice(-8) });
    }
  }
  return tools;
}

function snapshot(order: Document, action: Operation) {
  const job = action.job;
  return hash(JSON.stringify([order.reference, order.fulfillmentRevision, verificationReport(order).fingerprint,
    order.status, order.verification?.state, order.dispatch?.id, order.refund?.status, order.submissionRevision,
    action.tool, action.description, job?.key, job?.messageId, job?.retries, job?.task, order.archiveRetries, action.event?._id, action.event?.lockedUntil]));
}

export function proposeOperation(order: Document, action: Operation, staffId: string) {
  const reference = order.reference;
  return { reference, description: action.description, token: sign({ purpose: 'agent-operation', reference,
    staffId, target: snapshot(order, action), exp: Date.now() + 300000 }) };
}

const intent = z.strictObject({ purpose: z.literal('agent-operation'), reference: z.string().regex(/^SW-[0-9A-F]{16}$/),
  staffId: z.string(), target: z.string().length(64), exp: z.number().int() });

export async function confirmOperation(database: Db, token: string, staff: StaffSession) {
  if (!staff.permissions.includes('agent:sandbox') || !staff.permissions.includes('orders:write')) {
    throw new HostedAgentError('Forbidden', 403);
  }
  const conflict = new HostedAgentError('Action expired, already handled or no longer eligible. Ask for a new proposal.', 409);
  let data;
  try { data = intent.parse(unsign(token)); } catch { throw conflict; }
  if (data.staffId !== staff.id) throw conflict;
  const orders = database.collection('orders');
  const order = await orders.findOne({ reference: data.reference, customerType: 'b2c', paymentMode: 'live' });
  if (!order || !liveOrder(order)) throw conflict;
  const action = (await loadTools(database, order)).actions.find(a => snapshot(order, a) === data.target);
  if (!action) throw conflict;
  const audit = { action: action.tool, by: staff.id, at: new Date() };
  const match = { _id: order._id, fulfillmentRevision: order.fulfillmentRevision ?? null,
    status: order.status, 'refund.status': order.refund?.status ?? null };
  let queued = false;
  switch (action.tool) {
    case 'retry_return': {
      const event = action.event!;
      const vendor = await vendorForTask(database, order, action.job!.task);
      if (!vendor || vendor.whatsapp !== '+' + event.sender) throw conflict;
      queued = !!(await database.collection<WhatsAppEvent>('whatsapp_events').updateOne({
        _id: event._id, state: 'review', reference: order.reference, attempts: event.attempts,
        lockedUntil: event.lockedUntil ?? { $exists: false }
      }, { $set: { state: 'pending', attempts: 0 }, $push: { history: audit } as never })).modifiedCount;
      break;
    }
    case 'retry_delivery': {
      const job = action.job!;
      if (!await resolveTask(database, job.task, job.code)) throw conflict;
      queued = !!(await retryDelivery(database.collection('notification_jobs'), job, audit)).modifiedCount;
      break;
    }
    case 'remind_vendor':
      queued = await scheduleReminder(database, action.job!, order, staff.id);
      break;
    case 'request_correction':
      queued = await requestCorrection(orders, order, action.note!, staff);
      break;
    case 'recover_archive':
      queued = !!(await orders.updateOne({ ...match, submissionState: 'pending', submissionAttempts: order.submissionAttempts,
        submissionRevision: order.submissionRevision ?? null, submissionLockedUntil: order.submissionLockedUntil ?? null }, {
        $set: { submissionAttempts: 0 }, $unset: { submissionLockedUntil: '' },
        $inc: { fulfillmentRevision: 1, archiveRetries: 1 }, $push: { history: audit } as Document
      })).modifiedCount;
      break;
    case 'dispatch':
      if (!staff.permissions.includes('orders:approve') || !order.verification.assignments.length) throw conflict;
      for (const {service} of order.verification.assignments) {
        if (!await vendorForTask(database, order, { kind: 'vendor', service, reference: order.reference, dispatchId: order.dispatch.id })) throw conflict;
      }
      queued = !!(await orders.updateOne({ ...match, 'dispatch.id': order.dispatch.id, 'dispatch.state': 'ready',
        'dispatch.automatic': { $ne: true }, 'verification.state': 'approved', documentsCreatedAt: null, 'documents.0': { $exists: false } }, {
        $set: { 'dispatch.automatic': true, outboundPending: true }, $inc: { fulfillmentRevision: 1 },
        $push: { history: audit } as Document
      })).modifiedCount;
  }
  if (!queued) throw conflict;
  return { reference: order.reference, queued, tool: action.tool, description: action.description };
}
