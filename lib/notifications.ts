import { whatsappChannels } from '@/lib/whatsapp-channels';
import 'server-only';
import { resolveTask } from './fulfilment';
import { db } from './server';
import { download, type StoredFile } from './files';
import { money, services, insuranceLabels, type Insurance } from './catalog';
export async function queue(key: string, to: string, subject: string, text: string, phone?: string, files: StoredFile[] = []) {
  const database = await db();
  await database.collection('notification_jobs').updateOne({
    key
  }, {
    $setOnInsert: {
      key,
      to,
      subject,
      text,
      phone,
      files,
      emailSent: !to,
      whatsappSent: !phone,
      createdAt: new Date(),
      attempts: 0,
      status: 'pending'
    }
  }, {
    upsert: true
  });
  try {
    await deliver(key);
  } catch {/* Durable queue is retried by /api/jobs/notifications. */}
}
async function deliver(key: string) {
  return deliverJob(await db(), key);
}
export async function deliverJob(database: Awaited<ReturnType<typeof db>>, key: string, request = fetch) {
  const job = await database.collection('notification_jobs').findOneAndUpdate({
    key,
    status: 'pending',
    attempts: {
      $lt: 10
    }
  }, {
    $set: {
      status: 'sending',
      lockedAt: new Date()
    },
    $inc: {
      attempts: 1
    }
  }, {
    returnDocument: 'after'
  });
  if (!job) return;
  try {
    if (job.task) {
      const resolved = await resolveTask(database, job.task, job.code);
      if (!resolved) {
        await database.collection('notification_jobs').updateOne({ key }, { $set: { status: 'blocked', lastError: 'Order, approval or recipient changed. Review required.' } });
        return;
      }
      Object.assign(job, resolved);
    }
    // Older fulfilment jobs may predate explicit QA and release.
    const documents = key.startsWith('status-') ? [] : (job.files as StoredFile[]).map(file => download(file));
    const body = job.text + (documents.length ? '\n\nYour documents (links expire in 24 hours):\n' + documents.map(f => `${f.name}: ${f.url}`).join('\n') : '');
    const errors: string[] = [];
    if (!job.emailSent) {
      try {
        if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) throw new Error('Email notification provider is not configured');
        const res = await request('https://api.resend.com/emails', {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          headers: {
            Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': job.key
          },
          body: JSON.stringify({
            from: process.env.EMAIL_FROM,
            to: [job.to],
            subject: job.subject,
            text: body
          })
        });
        if (!res.ok) throw new Error('Email delivery failed');
        await database.collection('notification_jobs').updateOne({
          key
        }, {
          $set: {
            emailSent: true
          }
        });
      } catch (error) { errors.push(error instanceof Error ? error.message : 'Email delivery failed'); }
    }
    if (job.phone && !job.whatsappSent) {
      try {
        const vendor = job.task && !['release','reply'].includes(job.task.kind);
        const template = vendor ? process.env.WHATSAPP_VENDOR_TEMPLATE_NAME : process.env.WHATSAPP_TEMPLATE_NAME;
        const message = (vendor ? job.text + (documents.length ? ' Files (24h): ' + documents.map(file => file.url).join(' ') : '') : body).replace(/\s+/g, ' ').trim();
        if (job.task && message.length + job.subject.length > 1000) throw new Error('Message too long. Staff review required.');
        const phoneId = whatsappChannels().messagingId;
        if (!process.env.WHATSAPP_TOKEN || !phoneId || !template) throw new Error('WhatsApp provider is not configured');
        const res = await request(`https://graph.facebook.com/v23.0/${phoneId}/messages`, {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          headers: {
            Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: String(job.phone).replace(/\D/g, '').replace(/^0/, '234'),
            type: 'template',
            template: {
              name: template,
              language: {
                code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en'
              },
              components: [{
                type: 'body',
                parameters: [{
                  type: 'text',
                  text: job.subject
                }, {
                  type: 'text',
                  text: message.slice(0, 3000)
                }]
              }]
            }
          })
        });
        if (!res.ok) throw new Error('WhatsApp delivery failed');
        const messageId = (await res.json()).messages?.[0]?.id;
        if (typeof messageId !== 'string' || !messageId) throw new Error('WhatsApp acceptance was not confirmed.');
        await database.collection('notification_jobs').updateOne({
          key
        }, {
          $set: {
            whatsappSent: true, messageId, whatsappStatus: 'accepted', recipient: String(job.phone).replace(/\D/g, '').replace(/^0/, '234')
          }
        });
      } catch (error) { errors.push(error instanceof Error ? error.message : 'WhatsApp delivery failed'); }
    }
    if (errors.length) throw new Error(errors.join('; '));
    if (job.task?.kind === 'vendor') {
      await database.collection('orders').updateOne({
        reference: job.task.reference, 'dispatch.id': job.task.dispatchId, status: { $in: ['paid','processing'] }
      }, { $set: { status: 'processing', 'dispatch.state': 'sent', updatedAt: new Date() },
        $addToSet: { 'dispatch.sentServices': job.task.service } });
    }
    await database.collection('notification_jobs').updateOne({
      key
    }, {
      $set: {
        status: 'sent',
        sentAt: new Date(),
        ...(job.turnaroundDays && { followUpAt: new Date(Date.now() + job.turnaroundDays * 86400000) })
      },
      $unset: {
        lastError: ''
      }
    });
  } catch (e) {
    await database.collection('notification_jobs').updateOne({
      key
    }, {
      $set: {
        status: job.attempts >= 10 ? 'failed' : 'pending',
        lastError: e instanceof Error ? e.message : 'Notification failed'
      }
    });
    throw e;
  }
}
export async function retryNotifications() {
  const database = await db();
  await database.collection('notification_jobs').updateMany({
    status: 'sending',
    lockedAt: {
      $lt: new Date(Date.now() - 300000)
    }
  }, {
    $set: {
      status: 'pending'
    }
  });
  await database.collection('notification_jobs').updateMany({ status: 'pending', attempts: { $gte: 10 } },
    { $set: { status: 'failed', lastError: 'Delivery attempt limit reached. Review before retrying.' } });
  const jobs = await database.collection('notification_jobs').find({
    status: 'pending',
    attempts: {
      $lt: 10
    }
  }).sort({ attempts: 1, createdAt: 1 }).limit(15).toArray();
  const results = await Promise.allSettled(jobs.map(j => deliver(j.key)));
  return {
    processed: jobs.length,
    failed: results.filter(r => r.status === 'rejected').length
  };
}
export async function notifyPaid(order: Record<string, unknown>) {
  const names = (order.services as string[]).map(id => services.find(s => s.id === id)?.name).filter(Boolean);
  const insurance = order.insurance as Insurance | undefined;
  const items = [...names, ...(insurance ? [insuranceLabels[insurance.kind]] : [])].join(', ');
  await queue(`paid-${order.reference}`, String(order.email), `SureWay: payment received · ${order.reference}`, `Hello ${order.name},\n\nYour payment of ${money(Number(order.total), true)} is confirmed.\nItems: ${items}\nVehicle: ${order.make} (${order.plate})\nReference: ${order.reference}\n\nTrack your request at ${process.env.APP_URL} using your reference and email. Our team will follow up with the next steps.`);
  if (process.env.TEAM_EMAIL) await queue(`team-${order.reference}`, process.env.TEAM_EMAIL, `New paid order · ${order.reference}`, `A new paid order is ready for processing. Reference: ${order.reference}. Sign in to review the application and assign vendors.\n${process.env.APP_URL}/admin#order=${encodeURIComponent(String(order.reference))}`);
}
