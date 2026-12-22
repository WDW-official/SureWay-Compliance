import 'server-only';
import type { Db, Document } from 'mongodb';
import { randomToken } from './server';
import { upload } from './files';
import { renderDocumentPreview } from './admin-document-preview';
import { connectDrive } from './drive-client';
import { vendorEnabled, vendorForTask } from './fulfilment';
import { mediaBytes, type WhatsAppEvent } from './whatsapp-events';
import type { OrderDocument } from './document-release';

export function replyFilter(event: WhatsAppEvent) {
  if (!event.replyTo && !event.code) return null;
  return { 'task.kind': { $in: ['vendor', 'correction', 'reminder'] }, whatsappSent: true, recipient: event.sender,
    ...(event.replyTo && { messageId: event.replyTo }), ...(event.code && { code: event.code }) };
}

async function matchReturn(database: Db, event: WhatsAppEvent) {
  const filter = replyFilter(event);
  if (!filter) return null;
  const jobs = await database.collection('notification_jobs').find(filter).limit(2).toArray();
  if (jobs.length !== 1) return null;
  const task = jobs[0].task;
  const order = await database.collection('orders').findOne({ reference: task.reference });
  if (!order) return null;
  const vendor = await vendorForTask(database, order, task);
  if (!vendor || vendor.whatsapp !== '+' + event.sender) return null;
  return { order, task, vendor };
}

export function nextVersion(files: OrderDocument[], service: string, messageKey: string, digest: string) {
  if (files.some(file => file.vendor?.messageKey === messageKey)) return 'duplicate';
  if (files.some(file => file.vendor?.digest === digest)) return 'conflict';
  const versions = files.filter(file => file.vendor?.service === service);
  if (versions.some(file => file.review?.state !== 'rejected')) return 'conflict';
  return versions.length + 1;
}

type ReturnProviders = {
  media: typeof mediaBytes;
  drive: () => Promise<Pick<Awaited<ReturnType<typeof connectDrive>>, 'save' | 'checkPrivateFolder'>>;
  store: typeof upload;
};

export async function receiveReturn(database: Db, event: WhatsAppEvent, providers: ReturnProviders = {
  media: mediaBytes, drive: connectDrive, store: upload
}) {
  const match = await matchReturn(database, event);
  if (!match) return 'No unique approved order, service and sender match';
  const { task, order, vendor } = match;
  const documents: OrderDocument[] = order.documents ?? [];
  await database.collection<WhatsAppEvent>('whatsapp_events').updateOne({ _id: event._id },
    { $set: { reference: order.reference, service: task.service } });
  if (documents.some(file => file.vendor?.messageKey === event._id)) return;
  const { bytes, ext, mime, digest } = await providers.media(event);
  const version = nextVersion(documents, task.service, event._id, digest);
  if (version === 'duplicate') return;
  if (version === 'conflict') return 'Duplicate file or an existing version still needs review';
  await renderDocumentPreview(bytes, 1);
  const root = process.env.GOOGLE_DRIVE_VENDOR_FOLDER_ID!;
  const drive = await providers.drive();
  await drive.checkPrivateFolder(root, order.email);
  const folder = await drive.save(root, 'returns-' + order.reference, order.reference);
  if (folder === order.driveFolderId) throw new Error('Shared folder');
  await drive.checkPrivateFolder(folder, order.email);
  const bucket = version === 1 ? 'Vendor Returns' : 'Corrections';
  const destination = await drive.save(folder, 'bucket-' + bucket, bucket);
  await drive.checkPrivateFolder(destination, order.email);
  const name = `${order.reference}-${task.service}-v${version}.${ext}`;
  const driveId = await drive.save(destination, event._id, name, bytes, mime);
  const stored = await providers.store(new File([new Uint8Array(bytes)], name, { type: mime }));
  const current = await matchReturn(database, event);
  if (!current || current.order.fulfillmentRevision !== order.fulfillmentRevision) throw new Error('Assignment changed');
  const now = new Date();
  const file: OrderDocument = { ...stored, id: randomToken(), uploadedAt: now,
    vendor: { vendorId: vendor.id, vendorName: vendor.name, dispatchId: task.dispatchId, service: task.service,
      version, messageKey: event._id, digest, driveId } };
  const saved = await database.collection('orders').updateOne({
    _id: order._id, status: order.status, fulfillmentRevision: order.fulfillmentRevision ?? null,
    'dispatch.id': task.dispatchId, 'verification.state': 'approved', 'documents.vendor.messageKey': { $ne: event._id }
  }, {
    $push: { documents: file, history: { action: 'vendor_return', at: now, documentId: file.id, service: task.service, version } } as Document,
    $set: { status: 'processing', documentsCreatedAt: order.documentsCreatedAt ?? now, updatedAt: now, vendorReviewPending: true },
    $inc: { fulfillmentRevision: 1 }
  });
  if (!saved.modifiedCount) throw new Error('Order changed');
}

export async function processReturns(database: Db) {
  if (!vendorEnabled()) return { processed: 0 };
  const events = database.collection<WhatsAppEvent>('whatsapp_events');
  const now = new Date();
  await events.updateMany({ type: 'return', state: 'working', lockedUntil: { $lte: now }, attempts: { $gte: 4 } },
    { $set: { state: 'review', reason: 'Processing interrupted. Check the order before retrying.' } });
  const event = await events.findOneAndUpdate({ type: 'return', attempts: { $lt: 4 },
    $or: [{ state: 'pending' }, { state: 'working', lockedUntil: { $lte: now } }] }, {
    $set: { state: 'working', lockedUntil: new Date(now.getTime() + 300000) }, $inc: { attempts: 1 }
  }, { sort: { createdAt: 1 }, returnDocument: 'after' });
  if (!event) return { processed: 0 };
  const lock = { _id: event._id, state: 'working' as const, attempts: event.attempts };
  try {
    const reason = await receiveReturn(database, event);
    await events.updateOne(lock, { $set: { state: reason ? 'review' : 'done', reason } });
  } catch {
    await events.updateOne(lock, { $set: { state: event.attempts >= 4 ? 'review' : 'pending',
      reason: 'Check the attachment, private Drive access and approved vendor assignment' } });
  }
  return { processed: 1 };
}

export async function processStatuses(database: Db) {
  const events = database.collection<WhatsAppEvent>('whatsapp_events');
  const batch = await events.find({ type: 'status', state: 'pending' }).sort({ createdAt: 1 }).limit(100).toArray();
  const jobs = database.collection('notification_jobs');
  for (const event of batch) {
    const match = { messageId: event.messageId, recipient: event.sender };
    const allowed = event.status === 'read' ? ['accepted','sent','delivered','failed'] :
      event.status === 'delivered' ? ['accepted','sent','failed'] : ['accepted','sent'];
    const failed = event.status === 'failed';
    const saved = await jobs.updateOne({ ...match, whatsappStatus: { $in: allowed } }, {
      $set: { whatsappStatus: event.status, whatsappUpdatedAt: new Date(),
        ...(failed && { status: 'failed', lastError: 'WhatsApp reported failed delivery. Verify the recipient and retry.' }) }
    });
    if (saved.matchedCount && ['delivered','read'].includes(event.status!)) {
      await jobs.updateOne({ ...match, status: 'failed', emailSent: true }, { $set: { status: 'sent' }, $unset: { lastError: '' } });
    }
    if (!saved.matchedCount && Date.now() - event.createdAt.getTime() < 300000 && !await jobs.findOne(match)) continue;
    await events.updateOne({ _id: event._id }, { $set: { state: 'done' } });
  }
  return batch.length;
}
