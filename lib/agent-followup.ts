import 'server-only';
import type { Db, Document } from 'mongodb';
import { hash, randomToken } from './server';
import { vendorEnabled, vendorForTask, waitingForVendor } from './fulfilment';

export async function scheduleReminder(database: Db, job: Document, order: Document, by: string) {
  if (!vendorEnabled() || !waitingForVendor(order, job) || job.followUpHandledAt) return false;
  const vendor = await vendorForTask(database, order, job.task);
  if (!vendor || vendor.whatsapp !== '+' + job.recipient) return false;
  const jobs = database.collection('notification_jobs');
  const key = 'fulfil-' + hash('reminder-' + job.key);
  const now = new Date();
  const result = await jobs.updateOne({ key }, { $setOnInsert: {
    key, task: { ...job.task, kind: 'reminder', scheduled: by === 'scheduler', originalKey: job.key },
    code: 'SW-R-' + randomToken().slice(0,20).toUpperCase(), subject: 'SureWay processing reminder',
    createdAt: now, attempts: 0, status: 'pending', files: [], emailSent: true, whatsappSent: false,
    history: [{ action: 'reminder_requested', by, at: now }]
  } }, { upsert: true });
  await jobs.updateOne({ key: job.key, status: 'sent' }, { $set: { followUpHandledAt: now } });
  return !!result.upsertedCount;
}

export async function monitorVendors(database: Db) {
  if (!vendorEnabled() || process.env.SUREWAY_AUTO_REMINDERS !== 'true') return 0;
  const jobs = database.collection('notification_jobs');
  const due = await jobs.find({ followUpAt: { $type: 'date', $lte: new Date() }, status: 'sent',
    followUpHandledAt: null }).sort({ followUpAt: 1 }).limit(20).toArray();
  let queued = 0;
  for (const job of due) {
    const order = await database.collection('orders').findOne({ reference: job.task.reference });
    if (order && await scheduleReminder(database, job, order, 'scheduler')) queued++;
    else await jobs.updateOne({ key: job.key, status: 'sent' }, { $set: { followUpHandledAt: new Date() } });
  }
  return queued;
}
