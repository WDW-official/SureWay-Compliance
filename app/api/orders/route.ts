import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { orderSchema } from '@/lib/validation';
import { calculatePricing, permitEvidenceVersion } from '@/lib/catalog';
import { db, requireCheckout, failure, randomToken, hash, sameOrigin, limit, indexes } from '@/lib/server';
import { resolveUpload } from '@/lib/files';
import { nameOrderUploads } from '@/lib/order-upload-names';
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const paymentMode = requireCheckout();
    await limit(request, 'orders', 8);
    const parsed = orderSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({
      error: parsed.error.issues[0].message
    }, {
      status: 400
    });
    const data = parsed.data;
    const reference = 'SW-' + randomBytes(8).toString('hex').toUpperCase();
    const accessToken = randomToken();
    const pricing = calculatePricing(data.services, data.delivery, data.vehicleType, data.insurance, data.vehicleUse);
    if (Math.round(pricing.total * 100) !== data.quotedTotalKobo) {
      return NextResponse.json({ error: 'Your price has changed. Refresh the page and review the updated total.' }, { status: 409 });
    }
    const uploads = nameOrderUploads(data.uploads.map(({ token, documentType, serviceId }) => ({
      ...resolveUpload(token), documentType, ...(serviceId && { serviceId })
    })), data.plate, data.insurance?.kind);
    if (new Set(uploads.map(file => file.publicId)).size !== uploads.length) {
      return NextResponse.json({ error: 'Upload each document only once.' }, { status: 400 });
    }
    await indexes();
    await (await db()).collection('orders').insertOne({
      ...data,
      customerType: 'b2c',
      permitEvidenceVersion,
      reviewConsentVersion: 2,
      aiDocumentReviewConsent: paymentMode === 'live' && data.aiDocumentReviewConsent,
      uploads,
      delivery: data.services.length ? data.delivery : 'collection',
      address: pricing.shipping ? data.address : '',
      services: [...new Set(data.services)],
      reference,
      accessTokenHash: hash(accessToken),
      pricing,
      total: pricing.total,
      status: 'payment_pending',
      paymentMode,
      submissionState: 'pending',
      submissionAttempts: 0,
      documents: [],
      createdAt: new Date(),
      updatedAt: new Date()
    });
    return NextResponse.json({
      reference,
      accessToken
    }, {
      status: 201
    });
  } catch (e) {
    return failure(e);
  }
}
