import { whatsappChannels } from '@/lib/whatsapp-channels';
import { supportQuery } from './agent-replies';
import 'server-only';
import type { Db, Document } from 'mongodb';
import { createHash } from 'node:crypto';
import { hash } from './server';

export type WhatsAppEvent = {
  _id: string; type: 'return' | 'status' | 'support'; query?: string; sender: string; messageId: string;
  status?: string; mediaId?: string; mime?: string; digest?: string; replyTo?: string; code?: string;
  state: 'pending' | 'working' | 'review' | 'done'; createdAt: Date; attempts: number;
  reason?: string; lockedUntil?: Date; reference?: string; service?: string;
};
const list = (input: unknown): Document[] => Array.isArray(input) ? input.filter(v => v && typeof v === 'object') : [];
const short = (value: unknown) => typeof value === 'string' && value.length <= 512 ? value : undefined;

export function parseEvents(body: Document, phoneId: string): WhatsAppEvent[] {
  const events: WhatsAppEvent[] = [];
  if (!phoneId || body?.object !== 'whatsapp_business_account') return events;
  for (const entry of list(body.entry)) for (const change of list(entry.changes)) {
    const value = change.value;
    if (change.field !== 'messages' || value?.metadata?.phone_number_id !== phoneId) continue;
    for (const item of list(value.messages)) {
      const messageId = short(item.id), sender = short(item.from);
      if (!messageId || !sender || !/^\d{7,15}$/.test(sender)) continue;
      if (item.type === 'text') {
        const parsed = supportQuery(item.text?.body);
        const enabled = parsed && process.env.SUREWAY_WHATSAPP_REPLIES === 'true';
        events.push({ _id: hash('inbound-' + messageId), type: 'support', messageId, sender,
          ...parsed, state: enabled ? 'pending' : 'review', attempts: 0, createdAt: new Date(),
          reason: enabled ? undefined : 'WhatsApp text requires staff review' });
        continue;
      }
      const media = item.type === 'document' ? item.document : item.type === 'image' ? item.image : null;
      const codes = typeof media?.caption === 'string' ? media.caption.toUpperCase().match(/\bSW-R-[A-F0-9]{20}\b/g) : [];
      const mediaId = short(media?.id);
      const reason = !mediaId || !/^\d+$/.test(mediaId) ? 'No supported attachment' :
        (codes?.length ?? 0) > 1 ? 'Multiple return codes' : undefined;
      events.push({ _id: hash('inbound-' + messageId), type: 'return', messageId, sender,
        mediaId, mime: short(media?.mime_type), digest: short(media?.sha256), code: codes?.[0],
        replyTo: short(item.context?.id), state: reason ? 'review' : 'pending', reason, attempts: 0, createdAt: new Date() });
    }
    for (const item of list(value.statuses)) {
      const messageId = short(item.id), sender = short(item.recipient_id);
      if (!messageId || !sender || !['sent','delivered','read','failed'].includes(item.status)) continue;
      events.push({ _id: hash('status-' + messageId + '-' + item.status), type: 'status', messageId, sender,
        status: item.status, state: 'pending', createdAt: new Date(), attempts: 0 });
    }
  }
  return events;
}

export async function recordEvents(database: Db, events: WhatsAppEvent[]) {
  if (!events.length) return;
  await database.collection<WhatsAppEvent>('whatsapp_events').bulkWrite(events.map(event => ({
    updateOne: { filter: { _id: event._id }, update: { $setOnInsert: event }, upsert: true }
  })));
}

export async function mediaBytes(event: WhatsAppEvent, request = fetch) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneId = whatsappChannels().messagingId;
  if (!token || !phoneId || !event.mediaId || !/^\d+$/.test(event.mediaId)) throw new Error('Media unavailable');
  const get = (url: string) => request(url, { headers: { Authorization: 'Bearer ' + token },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(18000) });
  const response = await get(`https://graph.facebook.com/v23.0/${event.mediaId}?phone_number_id=${encodeURIComponent(phoneId)}`);
  if (!response.ok) throw new Error('Media lookup failed');
  const meta = await response.json();
  const url = new URL(meta.url);
  const mime = meta.mime_type;
  const max = 10 * 1024 * 1024;
  if (url.origin !== 'https://lookaside.fbsbx.com' || url.username || url.password ||
      !['application/pdf','image/jpeg','image/png'].includes(mime) || (event.mime && event.mime !== mime) ||
      !Number.isSafeInteger(meta.file_size) || meta.file_size < 1 || meta.file_size > max) throw new Error('Invalid media metadata');
  const file = await get(url.href);
  if (!file.ok || !file.body) throw new Error('Media unavailable');
  const reader = file.body.getReader();
  const chunks: Buffer[] = [];
  let length = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    length += chunk.value.length;
    if (length > meta.file_size) { await reader.cancel(); throw new Error('Oversize attachment'); }
    chunks.push(Buffer.from(chunk.value));
  }
  const bytes = Buffer.concat(chunks);
  const digest = createHash('sha256').update(bytes).digest();
  const hashes = [event.digest, meta.sha256].filter(Boolean);
  if (length !== meta.file_size || !hashes.length || hashes.some(h => h !== digest.toString('hex') && h !== digest.toString('base64'))) {
    throw new Error('Attachment integrity check failed');
  }
  const ext = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : 'jpg';
  if ((ext === 'pdf' && bytes.subarray(0,5).toString() !== '%PDF-') ||
      (ext === 'png' && bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a') ||
      (ext === 'jpg' && bytes.subarray(0,3).toString('hex') !== 'ffd8ff')) throw new Error('Attachment type mismatch');
  return { bytes, mime, ext, digest: digest.toString('hex') };
}
