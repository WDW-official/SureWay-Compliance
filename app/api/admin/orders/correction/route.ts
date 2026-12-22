import { requireStaff } from '@/lib/staff';
import { db, failure, sameOrigin } from '@/lib/server';
import { requestCorrection } from '@/lib/request-correction';
import { refundPausesFulfillment } from '@/lib/refunds';
import { correctable, correctionRequest } from '@/lib/corrections';

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('orders:read');
    if (!staff.permissions.includes('orders:write') && !staff.permissions.includes('orders:approve')) throw new Error('Forbidden');
    const parsed = correctionRequest.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: 'Enter a correction request of 5–500 characters.' }, { status: 400 });
    const { reference, note } = parsed.data;
    const orders = (await db()).collection('orders');
    const order = await orders.findOne({ ...correctable, reference });
    if (!order || refundPausesFulfillment(order.refund, order.total)) {
      return Response.json({ error: 'This order cannot be corrected.' }, { status: 409 });
    }
    if (!await requestCorrection(orders, order, note, staff)) {
      return Response.json({ error: 'Order changed. Refresh and retry.' }, { status: 409 });
    }
    return Response.json({ requested: true });
  } catch (error) { return failure(error); }
}
