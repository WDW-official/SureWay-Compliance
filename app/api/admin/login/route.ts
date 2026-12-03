import { z } from 'zod';
import { equal, failure, limit, sameOrigin } from '@/lib/server';
import { matchesStaffPassword, setStaffCookie, staffCollection, staffIsConfigured } from '@/lib/staff';
import { staffPasswordMaxLength } from '@/lib/staff-permissions';

const credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
  password: z.string().min(1).max(staffPasswordMaxLength)
});

export async function GET() {
  try {
    return Response.json({ setup: !await staffIsConfigured() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    await limit(request, 'admin-login', 5);
    const parsed = credentials.safeParse(await request.json());
    const invalid = () => Response.json({ error: 'Invalid credentials' }, { status: 401 });
    if (!parsed.success) return invalid();
    const { email, password } = parsed.data;
    if (!await staffIsConfigured()) {
      if (email) return Response.json({ error: 'Staff sign-in is unavailable until a workspace administrator completes setup.' }, { status: 409 });
      const setupPassword = process.env.ADMIN_PASSWORD;
      if (!setupPassword || setupPassword.length < 16) throw new Error('Admin access is not configured yet.');
      if (!equal(password, setupPassword)) return invalid();
      await setStaffCookie();
    } else {
      if (!email) return Response.json({ error: 'Workspace setup is complete. Sign in with your staff email and password.' }, { status: 409 });
      const staff = await (await staffCollection()).findOne({ email, active: true });
      if (!await matchesStaffPassword(password, staff?.passwordHash) || !staff) return invalid();
      await setStaffCookie(staff._id, staff.sessionVersion);
    }
    return Response.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
