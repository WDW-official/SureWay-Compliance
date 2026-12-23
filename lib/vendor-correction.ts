import 'server-only';
import type { Document } from 'mongodb';
import type { OrderDocument } from './document-release';
import { hash } from './server';

// Bind approval to the rejected bytes, message and the current vendor assignment.
export function correctionScope(order: Document, file: OrderDocument) {
  const { vendor, review } = file;
  if (!vendor || !file.id || !vendor.digest || file.release || review?.state !== 'rejected' ||
      order.verification?.state !== 'approved' || !vendor.dispatchId || vendor.dispatchId !== order.dispatch?.id ||
      order.documents.some((other: OrderDocument) => other.vendor?.service === vendor.service &&
        other.vendor.version > vendor.version)) return null;
  const assignment = order.verification.assignments?.find((entry: Document) => entry.service === vendor.service);
  if (!assignment || assignment.vendorId !== vendor.vendorId || !Number.isInteger(assignment.revision)) return null;
  return hash(JSON.stringify([order.reference, file.id, vendor.digest, vendor.version, review.id, review.note,
    vendor.dispatchId, vendor.service, vendor.vendorId, assignment.revision, order.verification.fingerprint]));
}

export function correctionApproved(order: Document, file: OrderDocument) {
  const approval = file.review?.correctionApproval;
  return !!approval?.by && approval.by === process.env.SUREWAY_VICTORIA_STAFF_ID?.trim() &&
    approval.scope === correctionScope(order, file);
}
