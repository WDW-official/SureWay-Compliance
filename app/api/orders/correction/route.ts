import { db, failure, hash, limit, sameOrigin } from '@/lib/server';
import { requiredPermitUploads, type UploadKind } from '@/lib/catalog';
import { correctable, correctionAction, correctionFields } from '@/lib/corrections';
import { refundPausesFulfillment } from '@/lib/refunds';
import { resolveUpload, type StoredFile } from '@/lib/files';
import { nameOrderUploads } from '@/lib/order-upload-names';
import { after } from 'next/server';
import { processPaidReview, newPaidReview } from '@/lib/b2c-agent-pilot';

export const maxDuration = 130;

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    await limit(request, 'correction', 20);
    const parsed = correctionAction.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: 'Check your link, details and confirmation.' }, { status: 400 });
    const input = parsed.data;
    const orders = (await db()).collection('orders');
    const match = { ...correctable, reference: input.reference, 'correction.state': 'requested',
      'correction.tokenHash': hash(input.token), 'correction.expiresAt': { $gt: new Date() } };
    const order = await orders.findOne(match);
    if (!order || refundPausesFulfillment(order.refund, order.total)) {
      return Response.json({ error: 'This link is invalid, expired or already used. Contact SureWay for a new link.' }, { status: 410 });
    }
    const { kinds } = requiredPermitUploads(order.services, order.requests, order.permitEvidenceVersion, order.insurance);
    const delivery = order.delivery === 'delivery';
    if (input.action === 'view') {
      const { name, phone, make, plate, colour, address } = order;
      return Response.json({ note: order.correction.note, name, phone, make, plate, colour, address, delivery, kinds },
        { headers: { 'Cache-Control': 'no-store' } });
    }
    const fields = correctionFields(input, delivery);
    const changed = Object.entries(fields).some(([key, value]) => order[key] !== value);
    if (!changed && !input.replacements.length) throw new Error('Change a field or upload a replacement.');
    const replacements = new Map<UploadKind, StoredFile>();
    for (const file of input.replacements) {
      if (!kinds.includes(file.documentType) || replacements.has(file.documentType)) throw new Error('Invalid replacement document.');
      replacements.set(file.documentType, resolveUpload(file.token));
    }
    const original: (StoredFile & {documentType: UploadKind})[] = order.uploads;
    const uploads = nameOrderUploads(original.map(file => {
      const replacement = replacements.get(file.documentType);
      return replacement ? { ...replacement, documentType: file.documentType } : file;
    }), fields.plate, order.insurance?.kind);
    if (new Set(uploads.map(file => file.publicId)).size !== uploads.length ||
        kinds.some(kind => !uploads.some(file => file.documentType === kind))) throw new Error('Invalid or missing uploads.');
    const now = new Date();
    const result = await orders.updateOne({
      ...match, 'correction.expiresAt': { $gt: now }, fulfillmentRevision: order.fulfillmentRevision ?? null,
      $or: [{ submissionLockedUntil: null }, { submissionLockedUntil: { $lte: now } }]
    }, {
      $set: { ...fields, uploads, updatedAt: now, 'correction.state': 'submitted', 'correction.submittedAt': now,
        submissionState: 'pending', submissionAttempts: 0, documentsBelongToVehicle: !!kinds.length,
        ...(order.aiReview && { aiReview: {
          ...newPaidReview(order.createdAt, order.paidAt),
          history: [...(order.aiReview.history ?? []), { action: 'correction_submitted', at: now }, { action: 'assessment_queued', at: now }]
        } }) },
      $unset: { 'correction.tokenHash': '', submissionLockedUntil: '', submissionError: '' },
      $inc: { fulfillmentRevision: 1, submissionRevision: 1 },
      $push: { history: { action: 'correction_submitted', at: now, replaced: [...replacements.keys()] } } as import('mongodb').Document
    });
    if (!result.modifiedCount) return Response.json({ error: 'Order is being updated. Refresh and retry shortly.' }, { status: 409 });
    if (order.aiReview) after(async () => {
      try { await processPaidReview(order.reference); }
      catch { console.warn('Corrected application assessment could not finish'); }
    });
    return Response.json({ saved: true });
  } catch (error) { return failure(error); }
}
