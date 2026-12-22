import 'server-only';
import type { Collection, Document } from 'mongodb';
import { hash, randomToken } from './server';
import { queue } from './notifications';
import { correctable } from './corrections';

export async function requestCorrection(orders: Collection, order: Document, note: string, staff: { id: string; name: string }) {
  const reference = order.reference;
  const token = randomToken();
  const link = new URL('/correct', process.env.APP_URL);
  link.hash = new URLSearchParams({ reference, token }).toString();
  const now = new Date();
  const correction = { state: 'requested', tokenHash: hash(token), note, by: staff.id, requestedAt: now,
    expiresAt: new Date(now.getTime() + 48 * 3600000) };
  const result = await orders.updateOne({
    ...correctable, 'refund.status': order.refund?.status ?? null, _id: order._id, fulfillmentRevision: order.fulfillmentRevision ?? null
  }, {
    $set: { correction, updatedAt: now }, $unset: { verification: '', dispatch: '' }, $inc: { fulfillmentRevision: 1 },
    $push: { history: { action: 'correction_requested', by: staff.id, staffName: staff.name, at: now, note } } as import('mongodb').Document
  });
  if (!result.modifiedCount) return false;
  await queue('correction-' + hash(token), order.email, 'SureWay · Correction requested for ' + reference,
    `Please correct your application for ${reference}.\n\n${note}\n\nUse this private link within 48 hours. No new payment is required.\n${link.href}`);
  return true;
}
