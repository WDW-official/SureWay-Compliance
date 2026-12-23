import { isVictoria } from '@/lib/victoria';
import { currentReview, currentApproval, reviewScreenScope } from '@/lib/refund-authority';
import { correctionApproved, correctionScope } from '@/lib/vendor-correction';
import { mayFulfil, verificationReport } from '@/lib/order-verification';
import { requireStaff } from '@/lib/staff';
import { NextResponse } from 'next/server';
import { db, failure, hash, randomToken, sameOrigin } from '@/lib/server';
import { upload, type StoredFile } from '@/lib/files';
import { statuses, statusLabels, type UploadKind, type UploadServiceId } from '@/lib/catalog';
import { queue } from '@/lib/notifications';
import { issuanceStatuses } from '@/lib/cancellation';
import { refundPausesFulfillment } from '@/lib/refunds';
import { retailOrders } from '@/lib/admin-orders';
import { allServicesReleased, type OrderDocument } from '@/lib/document-release';
export async function GET(request: Request) {
  try {
    const staff = await requireStaff('orders:read');
    const reference = new URL(request.url).searchParams.get('reference');
    const orders = await (await db()).collection('orders').find({ ...retailOrders, ...(reference && { reference }) }, {
      projection: {
        financeAudit: 0, documentAudit: 0,
        accessTokenHash: 0,
        'correction.tokenHash': 0,
        consent: 0,
        driveFiles: 0,
        archivedFileKeys: 0,
        ...(!staff.permissions.includes('documents:download') && { driveFolderId: 0 })
      }
    }).sort({
      createdAt: -1
    }).limit(reference ? 1 : 200).toArray();
    return NextResponse.json(orders.map(o => ({
      ...o,
      exceptionReview: undefined,
      reviewScope: isVictoria(staff) ? reviewScreenScope(o) : undefined,
      financeReview: staff.permissions.some(p => p === 'orders:approve' || p === 'refunds') && currentReview(o)
        ? { id: o.exceptionReview.id, approval: currentApproval(o) } : undefined,
      ...(reference && { report: verificationReport(o) }),
      uploads: ((o.uploads ?? []) as (StoredFile & { documentType?: UploadKind; serviceId?: UploadServiceId })[]).map(file => ({
        id: hash(file.publicId), name: file.name,
        documentType: file.documentType, serviceId: file.serviceId
      })),
      documents: ((o.documents ?? []) as OrderDocument[]).map(file => ({
        name: file.name, id: file.id ?? hash(file.publicId), service: file.service,
        vendor: file.vendor && { service: file.vendor.service, vendorName: file.vendor.vendorName, version: file.vendor.version },
        correctionApproved: correctionApproved(o, file),
        correctionScope: isVictoria(staff) ? correctionScope(o, file) : null,
        review: file.review && { ...file.review, correctionApproval: undefined }, release: file.release, renewal: file.renewal
      }))
    })), {
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  } catch (e) {
    return failure(e);
  }
}
export async function PATCH(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('orders:write');
    const length = Number(request.headers.get('content-length'));
    if (!length || length > 11 * 1024 * 1024) throw new Error('Files must be smaller than 10 MB.');
    const form = await request.formData();
    const reference = String(form.get('reference') || ''),
      status = String(form.get('status') || '');
    if (!statuses.includes(status as typeof statuses[number]) || status === 'paid' || status === 'payment_pending') throw new Error('Invalid status transition');
    const database = await db();
    const orders = database.collection('orders');
    const order = await orders.findOne({
      ...retailOrders, reference
    });
    if (!order) throw new Error('Order not found');
    if (order.correction?.state === 'requested') return NextResponse.json({ error: 'Awaiting customer corrections.' }, { status: 409 });
    if (order.status === 'cancelled') return NextResponse.json({ error: 'This order has been cancelled.' }, { status: 409 });
    if (order.status === 'payment_pending' || !order.paidAt || !order.paystackTransactionId) throw new Error('Only orders with verified payment can be processed.');
    if (refundPausesFulfillment(order.refund, order.total)) {
      return NextResponse.json({ error: 'Fulfillment is paused for this refund.' }, { status: 409 });
    }
    if (order.status === 'completed' && status !== 'completed') return NextResponse.json({ error: 'Completed orders cannot return to fulfillment.' }, { status: 409 });
    if (!await mayFulfil(database, order)) {
      return NextResponse.json({ error: 'Current order and vendor approval is required before fulfilment.' }, { status: 409 });
    }
    const file = form.get('file');
    const documents: OrderDocument[] = [...(order.documents ?? [])];
    const hasFile = file instanceof File && file.size > 0;
    const assigned: string[] = order.verification?.assignments?.map((item: { service: string }) => item.service) ?? [];
    const service = String(form.get('service') || (assigned.length === 1 ? assigned[0] : ''));
    if (hasFile && assigned.length && !assigned.includes(service)) return NextResponse.json({ error: 'Select the service for this document.' }, { status: 400 });
    if (issuanceStatuses.includes(status) && !allServicesReleased(documents, order.email, assigned)) {
      return NextResponse.json({ error: 'Approve and release a version for each service before this status update. Upload it while the order is in processing.' }, { status: 409 });
    }
    if (order.insurance && !order.services.length && ['out_for_delivery', 'ready_for_collection'].includes(status)) {
      throw new Error('Insurance-only orders are fulfilled digitally.');
    }
    if (status === 'out_for_delivery' && order.delivery !== 'delivery') throw new Error('This order is for collection.');
    if (status === 'ready_for_collection' && order.delivery !== 'collection') throw new Error('This order is for delivery.');
    let revision = order.fulfillmentRevision ?? null;
    let documentsCreatedAt = order.documentsCreatedAt;
    if (hasFile && !documentsCreatedAt) {
      const now = new Date();
      const marked = await orders.findOneAndUpdate(
        { _id: order._id, status: order.status, fulfillmentRevision: revision },
        { $set: { documentsCreatedAt: now, updatedAt: now }, $inc: { fulfillmentRevision: 1 } },
        { returnDocument: 'after' }
      );
      if (!marked) return NextResponse.json({ error: 'This order changed. Refresh and try again.' }, { status: 409 });
      documentsCreatedAt = marked.documentsCreatedAt;
      revision = marked.fulfillmentRevision;
    }
    if (hasFile) documents.push({ ...await upload(file), ...(service && { service }), id: randomToken(), uploadedAt: new Date(), uploadedBy: staff.id });
    if (!documentsCreatedAt && (documents.length || issuanceStatuses.includes(status))) documentsCreatedAt = new Date();
    const result = await orders.updateOne({
      _id: order._id,
      status: order.status,
      fulfillmentRevision: revision
    }, {
      $set: {
        status,
        documents,
        ...(documentsCreatedAt && { documentsCreatedAt }),
        updatedAt: new Date()
      },
      $inc: { fulfillmentRevision: 1 },
      $push: {
        history: {
          status,
          at: new Date(),
          by: staff.id
        }
      }
    } as never);
    if (!result.matchedCount) return NextResponse.json({ error: 'This order changed. Refresh and try again.' }, { status: 409 });
    if (status !== order.status) await queue(`status-${reference}-${status}-${documents.length}`, order.channel === 'whatsapp' ? '' : order.email, `SureWay: ${statusLabels[status]} · ${reference}`, `Hello ${order.name},\n\nYour order ${reference} is now: ${statusLabels[status]}.\n${status === 'ready_for_collection' ? 'Our team will contact you with the collection location.' : ''}\nTrack your order at ${process.env.APP_URL}.`, order.channel === 'email' ? undefined : order.phone);
    return NextResponse.json({
      ok: true
    });
  } catch (e) {
    return failure(e);
  }
}
