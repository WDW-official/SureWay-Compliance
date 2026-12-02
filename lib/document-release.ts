import type { StoredFile } from './files';
import type { RenewalState } from './renewals';

export type OrderDocument = StoredFile & {
  id?: string;
  uploadedBy?: string;
  uploadedAt?: Date;
  review?: { id: string; state: 'approved' | 'rejected'; by: string; at: Date; note: string };
  reviewHistory?: NonNullable<OrderDocument['review']>[];
  release?: { email: string; by: string; at: Date };
  renewal?: { documentType: string; state: RenewalState; expiryDate: string | null; verifiedBy: string; verifiedAt: Date };
  renewalHistory?: NonNullable<OrderDocument['renewal']>[];
};

export function releasedDocuments(files: readonly OrderDocument[] = [], email: string) {
  return files.filter(file => file.review?.state === 'approved' && !!file.release && file.release.email === email);
}
