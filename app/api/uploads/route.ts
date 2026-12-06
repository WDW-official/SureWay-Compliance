import { NextResponse } from 'next/server';
import { failure, limit, RateLimitExceededError, sameOrigin, requireCheckout } from '@/lib/server';
import { upload, uploadToken, UploadProviderError } from '@/lib/files';
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    requireCheckout();
    const length = Number(request.headers.get('content-length'));
    if (!length || length > 11 * 1024 * 1024) throw new Error('Files must be smaller than 10 MB.');
    try {
      await limit(request, 'uploads', 15, 10000);
    } catch (error) {
      if (error instanceof RateLimitExceededError) throw error;
      console.warn('Upload database check failed', { type: error instanceof Error ? error.name : 'unknown' });
      return NextResponse.json({ error: 'The database is temporarily unavailable. Please try uploading again.' }, { status: 503 });
    }
    const form = await request.formData();
    const file = form.get('file');
    if (!(file instanceof File)) throw new Error('Select a file to upload.');
    const stored = await upload(file);
    return NextResponse.json({
      token: uploadToken(stored),
      name: stored.name
    });
  } catch (e) {
    if (e instanceof UploadProviderError) {
      console.warn('Upload storage failed', { timedOut: e.timedOut, providerStatus: e.providerStatus });
      return NextResponse.json({ error: e.message }, { status: e.timedOut ? 504 : 502 });
    }
    return failure(e);
  }
}
