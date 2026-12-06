import { NextResponse } from 'next/server';
import { configuredPaymentMode } from '@/lib/server';
export const dynamic = 'force-dynamic';
export async function GET() {
  return NextResponse.json({ demo: !configuredPaymentMode() }, { headers: { 'Cache-Control': 'no-store' } });
}
