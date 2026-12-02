import { z } from 'zod';
import { failure, limit, randomToken, sameOrigin } from '@/lib/server';
import { hashStaffPassword, initialStaffId, requireStaff, setStaffCookie, staffCollection } from '@/lib/staff';
import { staffPasswordMaxLength, staffPasswordMinLength, staffRoles } from '@/lib/staff-permissions';

const accountSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().max(200).pipe(z.email()),
  password: z.string().min(staffPasswordMinLength).max(staffPasswordMaxLength),
  role: z.enum(staffRoles).optional()
});

export async function GET() {
  try {
    const session = await requireStaff('staff');
    const staff = session.bootstrap ? [] : await (await staffCollection()).find({}, {
      projection: { name: 1, email: 1, role: 1, active: 1, createdAt: 1, createdBy: 1, updatedAt: 1, updatedBy: 1 }
    }).sort({ name: 1, _id: 1 }).toArray();
    return Response.json(staff, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const session = await requireStaff('staff');
    await limit(request, 'admin-create-staff', 8);
    const parsed = accountSchema.safeParse(await request.json());
    if (!parsed.success || (!session.bootstrap && !parsed.data.role)) {
      return Response.json({ error: `Enter a name, valid email, role and password of ${staffPasswordMinLength}–${staffPasswordMaxLength} characters.` }, { status: 400 });
    }
    const { name, email, password, role } = parsed.data;
    const selectedRole = session.bootstrap ? 'super-admin' : role!;
    const id = session.bootstrap ? initialStaffId : randomToken();
    await (await staffCollection()).insertOne({
      _id: id, name, email, role: selectedRole, active: true,
      passwordHash: await hashStaffPassword(password), sessionVersion: 0, createdAt: new Date(), createdBy: session.id
    });
    if (session.bootstrap) await setStaffCookie(id);
    return Response.json({ ok: true }, { status: 201 });
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error && error.code === 11000) {
      return Response.json({ error: 'That account already exists or setup was completed. Sign in again if necessary.' }, { status: 409 });
    }
    return failure(error);
  }
}

export async function PATCH(request: Request) {
  try {
    sameOrigin(request);
    const session = await requireStaff('staff');
    const parsed = z.object({ id: z.string(), active: z.boolean() }).safeParse(await request.json());
    if (!parsed.success || parsed.data.id === session.id || parsed.data.id === initialStaffId) {
      return Response.json({ error: 'This account cannot be changed here.' }, { status: 400 });
    }
    const result = await (await staffCollection()).updateOne({ _id: parsed.data.id }, {
      $set: { active: parsed.data.active, updatedAt: new Date(), updatedBy: session.id },
      $inc: { sessionVersion: 1 }
    });
    if (!result.matchedCount) return Response.json({ error: 'Staff account not found.' }, { status: 404 });
    return Response.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
