import { requireStaff } from '@/lib/staff';
import { db, failure, sameOrigin } from '@/lib/server';
import { reviewAction, saveVerification } from '@/lib/order-verification';

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const staff = await requireStaff('orders:read');
    const parsed = reviewAction.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: 'Complete the verification form.' }, { status: 400 });
    const input = parsed.data;
    return await saveVerification(await db(), staff, input);
  } catch (error) { return failure(error); }
}
