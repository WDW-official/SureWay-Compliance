import { requireStaff } from '@/lib/staff';
import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { db, failure, sameOrigin } from '@/lib/server';
export async function GET() {
  try {
    const staff = await requireStaff();
    if (!staff.permissions.includes('enquiries') && !staff.permissions.includes('notifications')) throw new Error('Forbidden');
    const database = await db();
    const [enquiries, notifications] = await Promise.all([staff.permissions.includes('enquiries') ? database.collection('enquiries').find(staff.role === 'operations' ? { kind: { $ne: 'fleet' } } : {}, {
      projection: { driveFiles: 0, archivedFileKeys: 0, ...(!staff.permissions.includes('documents:download') && { driveFolderId: 0 }) }
    }).sort({
      createdAt: -1
    }).limit(200).toArray() : [], staff.permissions.includes('notifications') ? database.collection('notification_jobs').find({
      status: {
        $ne: 'sent'
      }
    }, {
      projection: {
        key: 1,
        subject: 1,
        status: 1,
        lastError: 1,
        attempts: 1
      }
    }).limit(100).toArray() : []]);
    return NextResponse.json({
      enquiries,
      notifications
    }, {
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
    const staff = await requireStaff('enquiries');
    const {
      id,
      status
    } = await request.json();
    if (!ObjectId.isValid(id) || !['new', 'contacted', 'resolved'].includes(status)) throw new Error('Invalid enquiry update');
    await (await db()).collection('enquiries').updateOne({
      _id: new ObjectId(id),
      ...(staff.role === 'operations' && { kind: { $ne: 'fleet' } })
    }, {
      $set: {
        status,
        updatedAt: new Date(),
        updatedBy: staff.id
      }
    });
    return NextResponse.json({
      ok: true
    });
  } catch (e) {
    return failure(e);
  }
}
