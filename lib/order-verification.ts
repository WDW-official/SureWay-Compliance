import 'server-only';
import { z } from 'zod';
import type { Db, Document } from 'mongodb';
import { hash, randomToken } from './server';
import { orderPaymentMode } from './payment-mode';
import { retailOrders } from './admin-orders';
import type { StaffSession } from './staff-permissions';
import { requiredPermitUploads, uploadKindLabels } from './catalog';
import { refundPausesFulfillment } from './refunds';
import { checkLabels, vendorServices, type Assignment, type Check, type Report, type Vendor } from './verification';

export const vendorSchema = z.strictObject({
  name: z.string().trim().min(2).max(100), contact: z.string().trim().min(2).max(100),
  whatsapp: z.string().trim().regex(/^\+[1-9]\d{9,14}$/), email: z.email().max(200).toLowerCase(),
  services: z.array(z.enum(vendorServices.map(s => s.id))).min(1).max(vendorServices.length)
    .refine(ids => new Set(ids).size === ids.length),
  turnaroundDays: z.number().int().min(1).max(365), active: z.boolean()
});
export const vendorTarget = z.strictObject({ id: z.string().regex(/^[a-f0-9]{48}$/), revision: z.number().int().positive() });
const target = { reference: z.string().min(1).max(120), fingerprint: z.string().length(64), revision: z.number().int().nonnegative() };
export const reviewAction = z.discriminatedUnion('action', [
  z.strictObject({ ...target, action: z.literal('hold'), note: z.string().trim().min(5).max(500) }),
  z.strictObject({ ...target, action: z.literal('approve'), note: z.string().trim().max(500),
    checked: z.array(z.enum(Object.keys(checkLabels))), confirmed: z.literal(true),
    assignments: z.array(z.strictObject({ service: z.string(), vendorId: vendorTarget.shape.id, revision: vendorTarget.shape.revision })).max(vendorServices.length) })
]);

export function verificationReport(order: Document): Report {
  const ids: string[] = order.services ?? [];
  const services = [...new Set([...ids, ...(order.insurance ? [order.insurance.kind] : [])])];
  const uploads: Document[] = order.uploads ?? [];
  const requests = order.requests ?? {};
  const version = order.permitEvidenceVersion ?? 1;
  const { permits, kinds } = requiredPermitUploads(ids, requests, version, order.insurance);
  const present = new Set(uploads.map(file => file.documentType));
  const missing = version < 3 && (!permits.length || kinds.some(k => present.has(k))) ? [] :
    kinds.filter(k => !present.has(k)).map(k => uploadKindLabels[k]);
  if (version >= 4) {
    if (!order.make || !order.plate || !order.colour) missing.push('Vehicle details');
    if (permits.some(id => !requests[id]) || (order.insurance && !requests.insurance)) missing.push('Application type');
    if (kinds.length && !order.documentsBelongToVehicle) missing.push('Customer vehicle confirmation');
  }
  const checks: Check[] = ['readability', 'plate', 'make', 'colour'];
  if (order.insurance && requests.insurance === 'renewal') checks.push('insurance');
  if (ids.includes('speed-limiter') && requests['speed-limiter'] === 'renewal') checks.push('speed');
  if (order.insurance?.kind === 'comprehensive') checks.push('value');
  const review = order.aiReview;
  const dependencies = [order.reference, order.name, order.email, order.phone, order.delivery, order.address,
    order.vehicleType, order.vehicleUse, order.plate, order.make, order.colour, services, order.insurance, requests,
    order.pricing, order.total, order.paystackTransactionId, order.paidAt, order.paymentMode, order.submissionRevision,
    order.documentsBelongToVehicle, version, uploads.map(f => [f.publicId, f.documentType, f.serviceId])];
  const fingerprint = hash(JSON.stringify(dependencies));
  const reviewedFiles = !!(order.reviewConsentVersion === 2 && order.aiDocumentReviewConsent && review?.assessment?.checks &&
    review.evidenceHash === fingerprint && order.paymentMode === 'live');
  const results: Report['results'] = reviewedFiles ? review.assessment.checks : {};
  const values = checks.map(key => results[key]);
  const outcome = missing.length || values.includes('mismatch') ? 'Correction required' :
    values.includes('unreadable') ? 'Unreadable document' :
    reviewedFiles && review.assessment.findings === 'metadata_complete' && values.every(v => v === 'match') ?
      'Verified' : 'Manual review required';
  return { fingerprint, services, checks, missing, reviewedFiles, results, outcome,
    agentState: review?.state, summary: reviewedFiles ? review.assessment.summary : undefined };
}

export function eligibleForApproval(order: Document) {
  return order.paidAt instanceof Date && typeof order.paystackTransactionId === 'string' && !!order.paystackTransactionId && ['paid', 'processing'].includes(order.status) &&
    !order.documentsCreatedAt && !order.documents?.length && order.correction?.state !== 'requested' &&
    !refundPausesFulfillment(order.refund, order.total);
}

export function resolveAssignments(ids: string[], assignments: Assignment[], vendors: Vendor[]) {
  if (!ids.length || assignments.length !== ids.length) return null;
  const result = [];
  for (const service of ids) {
    const assignment = assignments.find(item => item.service === service);
    const vendor = vendors.find(v => v.id === assignment?.vendorId);
    if (!assignment || !vendor?.active || vendor.revision !== assignment.revision || !vendor.services.includes(service)) return null;
    result.push({ service, vendorId: vendor.id, revision: vendor.revision, vendorName: vendor.name });
  }
  return result;
}

export async function matchingVendors(database: Db, assignments: Assignment[]) {
  return database.collection<Vendor>('vendors').find({ id: { $in: assignments.map(item => item.vendorId) } }).toArray();
}

export async function mayFulfil(database: Db, order: Document) {
  if (order.correction?.state === 'requested' || refundPausesFulfillment(order.refund, order.total)) return false;
  // Orders already issued before the approval workflow retain their existing QA and release steps.
  if (order.documentsCreatedAt || order.documents?.length) return true;
  const approval = order.verification;
  if (!eligibleForApproval(order) || approval?.state !== 'approved') return false;
  const report = verificationReport(order);
  return approval.fingerprint === report.fingerprint && !!resolveAssignments(report.services, approval.assignments,
    await matchingVendors(database, approval.assignments));
}

const conflict = (error: string) => Response.json({ error }, { status: 409 });

export async function saveVerification(database: Db, staff: StaffSession, input: z.infer<typeof reviewAction>) {
  const approver = staff.permissions.includes('orders:approve');
  if (!approver && (input.action === 'approve' || !staff.permissions.includes('orders:write'))) throw new Error('Forbidden');
  const orders = database.collection('orders');
  const order = await orders.findOne({ ...retailOrders, reference: input.reference });
  if (!order || !eligibleForApproval(order)) return conflict('Only verified paid orders awaiting processing can be reviewed.');
  const report = verificationReport(order);
  if (report.fingerprint !== input.fingerprint || (order.fulfillmentRevision ?? 0) !== input.revision) {
    return conflict('The application has changed. Review the latest details.');
  }
  const now = new Date();
  const base = { by: staff.id, staffName: staff.name, at: now, note: input.note, fingerprint: report.fingerprint };
  let verification;
  if (input.action === 'hold') {
    verification = { ...base, state: 'held', assignments: [] };
  } else {
    if (report.missing.length || ['Correction required', 'Unreadable document'].includes(report.outcome)) {
      return conflict('Resolve the document issues before approval.');
    }
    if (order.aiReview?.state === 'running' && order.aiReview.lockUntil > now) return conflict('Wait for the active assessment to finish.');
    if (!report.checks.every(key => input.checked.includes(key)) || (report.outcome !== 'Verified' && input.note.length < 5)) {
      return conflict('Complete every check and record the manual verification where needed.');
    }
    const assignments = resolveAssignments(report.services, input.assignments, await matchingVendors(database, input.assignments));
    if (!assignments) return conflict('Select a current, active vendor for each service.');
    verification = { ...base, state: 'approved', assignments, checks: report.checks, outcome: report.outcome,
      results: report.results, paymentId: order.paystackTransactionId, submissionRevision: order.submissionRevision ?? 0 };
  }
  const dispatchId = randomToken();
  const automatic = process.env.SUREWAY_VENDOR_DISPATCH === 'true' && orderPaymentMode(order) === 'live';
  const result = await orders.updateOne({
    _id: order._id, status: order.status, fulfillmentRevision: order.fulfillmentRevision ?? null,
    'aiReview.state': order.aiReview?.state ?? null, 'aiReview.runId': order.aiReview?.runId ?? null,
    'correction.state': { $ne: 'requested' }, 'refund.status': order.refund?.status ?? null,
    documentsCreatedAt: null, 'documents.0': { $exists: false }
  }, {
    $set: { verification, updatedAt: now,
      ...(input.action === 'approve' && { outboundPending: automatic, dispatch: { state: 'ready', automatic, id: dispatchId, approvedAt: now, paymentMode: orderPaymentMode(order) } }) },
    ...(input.action === 'hold' && { $unset: { dispatch: '' } }),
    $inc: { fulfillmentRevision: 1 },
    $push: { history: { ...verification, action: input.action === 'approve' ? 'order_vendor_approved' : 'order_held' } } as Document
  });
  if (!result.modifiedCount) return conflict('Order changed during review. Refresh and retry.');
  // A vendor edit can race the approval write and miss it during invalidation.
  if (verification.state === 'approved') {
    const current = await matchingVendors(database, verification.assignments);
    if (!resolveAssignments(report.services, verification.assignments, current)) {
      await orders.updateOne({ _id: order._id, 'dispatch.id': dispatchId }, {
        $unset: { verification: '', dispatch: '' }, $inc: { fulfillmentRevision: 1 },
        $push: { history: { action: 'vendor_changed', at: new Date() } } as Document
      });
      return conflict('Vendor details changed. Review the current assignments.');
    }
  }
  return Response.json({ saved: true });
}
