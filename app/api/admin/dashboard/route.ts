import type { Document, Filter } from 'mongodb';
import { db, failure } from '@/lib/server';
import { requireStaff } from '@/lib/staff';
import { lagosDayStart, orderViewFilters, type OrderView, retailOrders } from '@/lib/admin-orders';

const pageSize = 25;
const noStore = { 'Cache-Control': 'no-store' };

export async function GET(request: Request) {
  try {
    await requireStaff('orders:read');
    const p = new URL(request.url).searchParams;
    const segment = p.get('segment') || 'b2c';
    const view = p.get('view') || 'all';
    const from = p.get('from');
    const to = p.get('to');
    const q = (p.get('q') || '').trim();
    const requestedPage = Number(p.get('page') || 1);
    if (!['b2c', 'b2b'].includes(segment) || !Object.hasOwn(orderViewFilters, view) ||
        !Number.isSafeInteger(requestedPage) || requestedPage < 1 || q.length > 100) {
      return Response.json({ error: 'Choose valid dashboard filters.' }, { status: 400 });
    }
    const refreshedAt = new Date();
    if (segment === 'b2b') {
      return Response.json({ counts: null, orders: [], total: 0, page: 1, pageSize, refreshedAt, source: null }, { headers: noStore });
    }
    const start = from ? lagosDayStart(from) : undefined;
    const end = to ? new Date(lagosDayStart(to).getTime() + 86400000) : undefined;
    if (start && end && start >= end) return Response.json({ error: 'The end date must be on or after the start date.' }, { status: 400 });
    const base: Filter<Document> = {
      ...retailOrders,
      ...(start || end ? { createdAt: { ...(start && { $gte: start }), ...(end && { $lt: end }) } } : {})
    };
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const search = q ? { $or: ['reference', 'name', 'email', 'phone', 'plate', 'make'].map(field => ({ [field]: { $regex: escaped, $options: 'i' } })) } : {};
    const orders = (await db()).collection('orders');
    const keys = Object.keys(orderViewFilters) as OrderView[];
    const filter = { $and: [base, orderViewFilters[view as OrderView], search] };
    const [totals, total] = await Promise.all([
      Promise.all(keys.map(async key => {
        if (key !== 'qaExceptions') return orders.countDocuments({ ...base, ...orderViewFilters[key] });
        const [result] = await orders.aggregate<{ count: number }>([
          { $match: { ...base, ...orderViewFilters.qaExceptions } },
          { $unwind: '$documents' },
          { $match: { 'documents.review.state': 'rejected' } },
          { $count: 'count' }
        ]).toArray();
        return result?.count ?? 0;
      })),
      orders.countDocuments(filter)
    ]);
    const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
    const rows = await orders.find(filter, {
      projection: { reference: 1, name: 1, email: 1, phone: 1, make: 1, plate: 1, vehicleType: 1,
        services: 1, total: 1, status: 1, paidAt: 1, paystackTransactionId: 1, createdAt: 1,
        'verification.state': 1, 'correction.state': 1, delivery: 1, documentsCreatedAt: 1, documents: 1 }
    }).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray();
    return Response.json({
      counts: Object.fromEntries(keys.map((key, index) => [key, totals[index]])),
      orders: rows.map(({ documents, paystackTransactionId, paidAt, ...row }) => ({
        ...row, paymentVerified: paidAt instanceof Date && typeof paystackTransactionId === 'string' && !!paystackTransactionId,
        documentsCreated: !!row.documentsCreatedAt || Boolean(documents?.length), contactVerified: false
      })),
      total, page, pageSize, refreshedAt, source: 'Retail orders'
    }, { headers: noStore });
  } catch (error) {
    return failure(error);
  }
}
