import { mayFulfil } from '@/lib/order-verification';
import { requireStaff } from '@/lib/staff';
import { cancellableStatuses } from '@/lib/cancellation';
import { retailOrders } from '@/lib/admin-orders';
import { db, failure, sameOrigin } from '@/lib/server';

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('orders:write');
    const { reference } = await request.json();
    if (typeof reference !== 'string') return Response.json({ error: 'Enter a valid order reference.' }, { status: 400 });

    const now = new Date();
    const database = await db();
    const orders = database.collection('orders');
    const current = await orders.findOne({ ...retailOrders, reference });
    if (!current || !await mayFulfil(database, current)) {
      return Response.json({ error: 'Current order and vendor approval is required.' }, { status: 409 });
    }
    const order = await orders.findOneAndUpdate(
      { _id: current._id, fulfillmentRevision: current.fulfillmentRevision ?? null, 'correction.state': { $ne: 'requested' }, status: { $in: cancellableStatuses.filter(status => status !== 'payment_pending') },
        paidAt: { $type: 'date' }, paystackTransactionId: { $type: 'string', $ne: '' }, documentsCreatedAt: null },
      { $set: { documentsCreatedAt: now, documentsCreatedBy: staff.id, updatedAt: now }, $inc: { fulfillmentRevision: 1 } },
      { returnDocument: 'after' }
    );
    if (order) return Response.json({ documentsCreatedAt: order.documentsCreatedAt });
    const existing = await orders.findOne({ ...retailOrders, reference });
    if (existing?.documentsCreatedAt) return Response.json({ documentsCreatedAt: existing.documentsCreatedAt });
    return Response.json({ error: 'Document creation cannot be recorded for this order.' }, { status: 409 });
  } catch (error) {
    return failure(error);
  }
}
