import { NextResponse } from 'next/server';
import { failure, requireCheckout, limit } from '@/lib/server';
import { paystack, settle } from '@/lib/paystack';
export const maxDuration = 130;
export async function GET(request: Request) {
  try {
    const checkout = requireCheckout();
    await limit(request, 'verify', 12);
    const reference = new URL(request.url).searchParams.get('reference');
    if (!reference || !/^SW-[A-F0-9]{16}$/.test(reference)) throw new Error('Invalid payment reference');
    return NextResponse.json(await settle(await paystack('/transaction/verify/' + encodeURIComponent(reference)), checkout), {
      headers: {
        'Cache-Control': 'no-store'
      }
    });
  } catch (e) {
    return failure(e);
  }
}
