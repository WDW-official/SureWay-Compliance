import { customerProgress, trackingDocuments } from '@/lib/customer-progress';
import { NextResponse } from 'next/server';
import { db, failure, limit, sameOrigin } from '@/lib/server';
import { download } from '@/lib/files';
import { cancellationDeadline } from '@/lib/cancellation';
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    await limit(request, 'track', 10);
    const {
      reference,
      email
    } = await request.json();
    if (typeof reference !== 'string' || typeof email !== 'string') throw new Error('Enter a valid reference and email.');
    const order = await (await db()).collection('orders').findOne({
      reference: reference.trim().toUpperCase(),
      email: email.trim().toLowerCase()
    });
    if (!order) return NextResponse.json({
      error: 'No matching order was found.'
    }, {
      status: 404
    });
    return NextResponse.json({
      reference: order.reference,
      progress: customerProgress(order),
      reviewing: order.status === 'processing' && order.documents?.some((file: {release?: unknown; review?: {state: string}}) => !file.release && file.review?.state !== 'rejected'),
      channel: order.channel,
      make: order.make,
      plate: order.plate,
      status: order.status,
      correctionRequested: order.correction?.state === 'requested' && order.status !== 'cancelled',
      total: order.total,
      cancellableUntil: cancellationDeadline({
        status: order.status,
        createdAt: order.createdAt,
        documentsCreatedAt: order.documentsCreatedAt,
        documents: order.documents,
        history: order.history
      }),
      refundStatus: order.refund?.status ?? (order.status === 'cancelled' && order.paidAt ? 'review' : null),
      documents: trackingDocuments(order).map(file => download(file))
    }, {
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  } catch (e) {
    return failure(e);
  }
}
