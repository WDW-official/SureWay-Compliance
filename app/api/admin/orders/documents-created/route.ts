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
    const orders = (await db()).collection('orders');
    const order = await orders.findOneAndUpdate(
      { ...retailOrders, reference, status: { $in: cancellableStatuses.filter(status => status !== 'payment_pending') },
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
