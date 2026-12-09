import { z } from 'zod';
import { DocumentPreviewError, fetchPreviewSource, renderDocumentPreview } from '@/lib/admin-document-preview';
import { retailOrders } from '@/lib/admin-orders';
import type { OrderDocument } from '@/lib/document-release';
import { download } from '@/lib/files';
import { db, failure, hash, limit } from '@/lib/server';
import { requireStaff } from '@/lib/staff';

export const maxDuration = 60;
const headers = { 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'Referrer-Policy': 'no-referrer' };
const inputSchema = z.object({
  reference: z.string().min(1).max(120), kind: z.enum(['upload', 'output']), id: z.string().min(1).max(120),
  action: z.enum(['preview', 'download']), page: z.coerce.number().int().positive().max(10000).default(1)
});

export async function GET(request: Request) {
  try {
    const parsed = inputSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) return Response.json({ error: 'Invalid document request.' }, { status: 400, headers });
    const { reference, kind, id, action, page } = parsed.data;
    const staff = await requireStaff(action === 'download' ? 'documents:download' : 'orders:read');
    await limit(request, 'admin-document-' + staff.id, 45, 5000);
    const field = kind === 'upload' ? 'uploads' : 'documents';
    const order = await (await db()).collection('orders').findOne({ ...retailOrders, reference }, { projection: { [field]: 1 }, maxTimeMS: 5000 });
    const files: OrderDocument[] = order?.[field] ?? [];
    const file = files.find(file => (kind === 'output' && file.id || hash(file.publicId)) === id);
    if (!file) return Response.json({ error: 'Document not found on this order.' }, { status: 404, headers });
    if (action === 'download') return new Response(null, { status: 302, headers: { ...headers, Location: download(file, 90).url } });
    try {
      const preview = await renderDocumentPreview(await fetchPreviewSource(file), page);
      return new Response(preview.data, { headers: {
        ...headers, 'Content-Type': 'image/jpeg', 'Content-Disposition': 'inline', 'X-Document-Pages': String(preview.pageCount)
      } });
    } catch (error) {
      const expected = error instanceof DocumentPreviewError;
      return Response.json({ error: expected ? error.message : 'Could not render this document preview.' }, {
        status: expected ? error.status : 422, headers
      });
    }
  } catch (error) {
    const response = failure(error);
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    return response;
  }
}
