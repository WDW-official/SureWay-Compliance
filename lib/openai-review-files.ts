import 'server-only';
import { z } from 'zod';
import { download, type StoredFile } from './files';

const filesUrl = 'https://api.openai.com/v1/files';
const uploadedFile = z.object({ id: z.string().regex(/^file-[A-Za-z0-9_-]+$/) });

export async function withOrderReviewFiles<T>(
  files: StoredFile[], config: { key: string; projectId?: string },
  review: (attachments: { type: 'file_id'; file_id: string; path: string }[]) => Promise<T>, request = fetch
) {
  const headers = {
    Authorization: 'Bearer ' + config.key,
    ...(config.projectId && { 'OpenAI-Project': config.projectId })
  };
  const uploaded: string[] = [];
  const signal = AbortSignal.timeout(25000);
  try {
    const results = await Promise.allSettled(files.map(async file => {
      const extension = /\.(pdf|jpg|png)$/i.exec(file.publicId)?.[1].toLowerCase();
      if (!extension || !Number.isInteger(file.bytes) || file.bytes < 1 || file.bytes > 10 * 1024 * 1024) {
        throw new Error('Unsupported order attachment.');
      }
      const name = file.name;
      if (!/^[A-Za-z0-9-]+\.(pdf|jpg|png)$/.test(name) || !name.endsWith(`.${extension}`)) {
        throw new Error('Invalid order attachment name.');
      }
      const source = await request(download(file).url, { cache: 'no-store', signal });
      if (!source.ok) throw new Error('Order attachment could not be read.');
      const bytes = await source.arrayBuffer();
      if (bytes.byteLength !== file.bytes) throw new Error('Order attachment size changed.');
      const form = new FormData();
      form.append('file', new Blob([bytes]), name);
      form.append('purpose', 'user_data');
      form.append('expires_after[anchor]', 'created_at');
      form.append('expires_after[seconds]', '3600');
      const response = await request(filesUrl, { method: 'POST', headers, body: form, redirect: 'error', signal });
      if (!response.ok) throw new Error('OpenAI could not receive an order attachment.');
      const { id } = uploadedFile.parse(await response.json());
      uploaded.push(id);
      return { type: 'file_id' as const, file_id: id, path: `/workspace/${name}` };
    }));
    const attachments = results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    return await review(attachments);
  } finally {
    const cleanup = await Promise.allSettled(uploaded.map(id => request(`${filesUrl}/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers, redirect: 'error', signal: AbortSignal.timeout(5000)
    })));
    if (cleanup.some(result => result.status === 'rejected' || (!result.value.ok && result.value.status !== 404))) {
      console.warn('OpenAI order attachment cleanup did not complete; uploaded files are set to expire.');
    }
  }
}
