import { z } from 'zod';
import { failure, limit, sameOrigin } from '@/lib/server';
import { matchesStaffPassword, setStaffCookie, staffCollection } from '@/lib/staff';
import { staffPasswordMaxLength } from '@/lib/staff-permissions';

const credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1).max(staffPasswordMaxLength)
});

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    await limit(request, 'admin-login', 5);
    const parsed = credentials.safeParse(await request.json());
    const invalid = () => Response.json({ error: 'Invalid credentials' }, { status: 401 });
    if (!parsed.success) return invalid();
    const { email, password } = parsed.data;
    const staff = await (await staffCollection()).findOne({ email, active: true });
    if (!await matchesStaffPassword(password, staff?.passwordHash) || !staff) return invalid();
    await setStaffCookie(staff._id, staff.sessionVersion);
    return Response.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
