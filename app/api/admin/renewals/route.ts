import { db, failure } from '@/lib/server';
import { requireStaff } from '@/lib/staff';
import { retailOrders } from '@/lib/admin-orders';
import { lagosCalendarDate, renewalBands, renewalDateFilters, renewalDays, type RenewalBand } from '@/lib/renewals';

const pageSize = 25;
const headers = { 'Cache-Control': 'no-store' };

export async function GET(request: Request) {
  try {
    await requireStaff('orders:read');
    const params = new URL(request.url).searchParams;
    const band = params.get('band') || 'upcoming';
    const page = Number(params.get('page') || '1');
    if (!Object.hasOwn(renewalBands, band) || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
      return Response.json({ error: 'Choose a valid renewal filter or page.' }, { status: 400, headers });
    }
    const refreshedAt = new Date();
    const today = lagosCalendarDate(refreshedAt);
    const filters = renewalDateFilters(today);
    const selected = filters[band as RenewalBand];
    const orders = (await db()).collection('orders');
    const [result] = await orders.aggregate<{
      rows: { reference: string; make?: string; plate?: string; documentName: string; documentType?: string; expiryDate: string | null }[];
      selected: { count: number }[];
      upcoming: { count: number }[];
      expired: { count: number }[];
      unknown: { count: number }[];
    }>([
      { $match: { ...retailOrders, testCheckout: { $ne: true }, status: { $ne: 'cancelled' }, 'documents.release': { $exists: true } } },
      { $unwind: '$documents' },
      { $match: {
        'documents.review.state': 'approved',
        'documents.release.email': { $type: 'string' },
        'documents.renewal.state': { $nin: ['superseded', 'no-expiry'] },
        $expr: { $eq: ['$documents.release.email', '$email'] }
      } },
      { $project: {
        reference: 1, make: 1, plate: 1, documentName: '$documents.name', documentType: '$documents.renewal.documentType',
        documentId: '$documents.id', documentKey: '$documents.publicId',
        expiryDate: { $cond: [
          { $and: [{ $eq: ['$documents.renewal.state', 'current'] }, { $eq: [{ $type: '$documents.renewal.expiryDate' }, 'string'] }] },
          '$documents.renewal.expiryDate', null
        ] }
      } },
      { $facet: {
        upcoming: [{ $match: filters.upcoming }, { $count: 'count' }],
        expired: [{ $match: filters.expired }, { $count: 'count' }],
        unknown: [{ $match: filters.unknown }, { $count: 'count' }],
        selected: [{ $match: selected }, { $count: 'count' }],
        rows: [
          { $match: selected },
          { $sort: { expiryDate: 1, _id: 1, documentId: 1, documentKey: 1 } },
          { $skip: (page - 1) * pageSize }, { $limit: pageSize },
          { $project: { _id: 0, documentId: 0, documentKey: 0 } }
        ]
      } }
    ]).toArray();
    return Response.json({
      counts: {
        upcoming: result?.upcoming[0]?.count ?? 0,
        expired: result?.expired[0]?.count ?? 0,
        unknown: result?.unknown[0]?.count ?? 0
      },
      rows: (result?.rows ?? []).map(row => ({ ...row, daysRemaining: renewalDays(today, row.expiryDate) })),
      total: result?.selected[0]?.count ?? 0, page, pageSize, refreshedAt
    }, { headers });
  } catch (error) {
    return failure(error);
  }
}
