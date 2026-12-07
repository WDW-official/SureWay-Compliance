import { NextResponse } from 'next/server';
import { configuredPaymentMode } from '@/lib/server';
import { paidReviewConfig } from '@/lib/b2c-agent-pilot';
export const dynamic = 'force-dynamic';
export async function GET() {
  return NextResponse.json({
    demo: !configuredPaymentMode(),
    aiDocumentReview: paidReviewConfig()?.paymentMode === 'live'
  }, { headers: { 'Cache-Control': 'no-store' } });
}
