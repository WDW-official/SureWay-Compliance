import { NextResponse } from 'next/server';
import { isLive, isLocalPaystackTest } from '@/lib/server';
export const dynamic = 'force-dynamic';
export async function GET() {
  const testCheckout = isLocalPaystackTest();
  return NextResponse.json({
    demo: testCheckout || !isLive(),
    testCheckout
  });
}
