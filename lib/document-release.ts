import type { StoredFile } from './files';
import type { RenewalState } from './renewals';

export type OrderDocument = StoredFile & {
  id?: string;
  service?: string;
  uploadedBy?: string;
  uploadedAt?: Date;
  review?: { id: string; state: 'approved' | 'rejected'; by: string; at: Date; note: string; correctionApproval?: { scope: string; by: string; at: Date } };
  reviewHistory?: NonNullable<OrderDocument['review']>[];
  vendor?: { service: string; vendorId: string; vendorName: string; dispatchId: string; messageKey: string; digest: string; version: number; driveId: string };
  release?: { phone?: string; channel?: 'email' | 'whatsapp' | 'both'; email: string; by: string; at: Date };
  renewal?: { documentType: string; state: RenewalState; expiryDate: string | null; verifiedBy: string; verifiedAt: Date };
  renewalHistory?: NonNullable<OrderDocument['renewal']>[];
};

export function releasedDocuments(files: readonly OrderDocument[] = [], email: string) {
  return files.filter(file => file.review?.state === 'approved' && !!file.release && file.release.email === email);
}

export function allServicesReleased(files: readonly OrderDocument[], email: string, services: string[]) {
  const released = releasedDocuments(files, email).filter(file => file.renewal?.state !== 'superseded');
  if (!released.length) return false;
  if (!services.length) return true;
  return services.every(service => released.some(file => (file.vendor?.service ?? file.service) === service ||
    (services.length === 1 && !file.service && !file.vendor)));
}
