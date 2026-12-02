import { failure } from '@/lib/server';
import { requireStaff } from '@/lib/staff';

export async function GET() {
  try {
    return Response.json(await requireStaff(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return failure(error);
  }
}
