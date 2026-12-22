import 'server-only';
import type { Collection, Document } from 'mongodb';

export function retryDelivery(jobs: Collection, job: Document, audit: { at: Date; by: string; action: string }) {
  return jobs.updateOne({ _id: job._id, status: 'failed', retries: job.retries ?? null, messageId: job.messageId ?? null }, {
    $set: { status: 'pending', attempts: 0, ...(job.whatsappStatus === 'failed' && { whatsappSent: false }) },
    $unset: { lastError: '', escalatedAt: '' }, $inc: { retries: 1 }, $push: { history: audit } as never
  });
}
