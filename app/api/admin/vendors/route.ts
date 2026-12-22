import { requireStaff } from '@/lib/staff';
import { db, failure, randomToken, sameOrigin } from '@/lib/server';
import { vendorSchema, vendorTarget } from '@/lib/order-verification';
import type { Vendor } from '@/lib/verification';

export async function GET() {
  try {
    const staff = await requireStaff('orders:read');
    const manage = staff.permissions.includes('vendors:manage');
    if (!manage && !staff.permissions.includes('orders:write')) throw new Error('Forbidden');
    const projection = { _id: 0, id: 1, name: 1, revision: 1, services: 1, active: 1, turnaroundDays: 1,
      ...(manage && { email: 1, whatsapp: 1, contact: 1 }) };
    const vendors = await (await db()).collection('vendors').find(manage ? {} : { active: true }, { projection }).sort({ name: 1 }).toArray();
    return Response.json(vendors, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('vendors:manage');
    const parsed = vendorSchema.or(vendorSchema.extend(vendorTarget.shape)).safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: 'Check the vendor details, international WhatsApp number and supported services.' }, { status: 400 });
    const database = await db();
    const vendors = database.collection<Vendor & { updatedBy: string; updatedAt: Date }>('vendors');
    await vendors.createIndex({ id: 1 }, { unique: true });
    await vendors.createIndex({ whatsapp: 1 }, { unique: true });
    const now = new Date();
    const metadata = { updatedBy: staff.id, updatedAt: now };
    if ('id' in parsed.data) {
      const { id, revision, ...fields } = parsed.data;
      const result = await vendors.updateOne({ id, revision }, { $set: { ...fields, ...metadata }, $inc: { revision: 1 } });
      if (!result.matchedCount) return Response.json({ error: 'Vendor changed. Reload before editing.' }, { status: 409 });
      // Pending approvals are scoped to the exact vendor version reviewed by management.
      await database.collection('orders').updateMany({
        'verification.state': 'approved', 'verification.assignments': { $elemMatch: { vendorId: id, revision: { $lte: revision } } },
        documentsCreatedAt: null, 'documents.0': { $exists: false }, status: { $in: ['paid', 'processing'] }
      }, {
        $unset: { verification: '', dispatch: '' }, $inc: { fulfillmentRevision: 1 }, $set: { updatedAt: now },
        $push: { history: { action: 'vendor_changed', vendorId: id, at: now, by: staff.id } } as import('mongodb').Document
      });
    } else {
      await vendors.insertOne({ ...parsed.data, ...metadata, id: randomToken(), revision: 1 });
    }
    return Response.json({ saved: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 11000) {
      return Response.json({ error: 'That WhatsApp number already belongs to a vendor.' }, { status: 409 });
    }
    return failure(error);
  }
}
