import 'server-only';
import { MongoClient } from 'mongodb';
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { paystackKeyMode } from './payment-mode';
let client: Promise<MongoClient> | undefined;
let indexReady: Promise<unknown> | undefined;
export async function db() {
  if (!process.env.MONGODB_URI) throw new Error('Service setup is still in progress. Please try again later.');
  client ??= new MongoClient(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 7000
  }).connect().catch(e => {
    client = undefined;
    throw e;
  });
  const database = (await client).db(process.env.MONGODB_DB || 'sureway');
  indexReady ??= Promise.all([database.collection('orders').createIndex({
    reference: 1
  }, {
    name: 'unique_order_reference',
    unique: true,
    partialFilterExpression: { reference: { $type: 'string' } }
  }), database.collection('rate_limits').createIndex({
    expiresAt: 1
  }, {
    expireAfterSeconds: 0
  }), database.collection('notification_jobs').createIndex({
    key: 1
  }, {
    unique: true
  }), database.collection('notification_jobs').createIndex({ messageId: 1 }),
  database.collection('notification_jobs').createIndex({ 'task.reference': 1 }),
  database.collection('notification_jobs').createIndex({ followUpHandledAt: 1, followUpAt: 1 }, { sparse: true }),
  database.collection('whatsapp_events').createIndex({ reference: 1, state: 1 }),
  database.collection('whatsapp_events').createIndex({ type: 1, state: 1, createdAt: 1 }),
  database.collection('orders').createIndex({ outboundPending: 1 }),
  ...['orders', 'enquiries'].map(name => database.collection(name).createIndex({ submissionState: 1, submissionLockedUntil: 1, createdAt: 1 }))]).catch(e => {
    indexReady = undefined;
    throw e;
  });
  await indexReady;
  return database;
}
export const configuredPaymentMode = () => paystackKeyMode(process.env.PAYSTACK_SECRET_KEY);
export const randomToken = () => randomBytes(24).toString('hex');
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
function secret() {
  const value = process.env.ADMIN_SESSION_SECRET;
  if (!value || value.length < 32) throw new Error('Admin access has not been configured.');
  return value;
}
export function sign(value: unknown) {
  const body = Buffer.from(JSON.stringify(value)).toString('base64url');
  return body + '.' + createHmac('sha256', secret()).update(body).digest('base64url');
}
export function unsign(value: string): Record<string, unknown> {
  const [body, sig] = value.split('.');
  if (!body || !sig || !equal(sig, createHmac('sha256', secret()).update(body).digest('base64url'))) throw new Error('Invalid session');
  const data = JSON.parse(Buffer.from(body, 'base64url').toString());
  if (data.exp < Date.now()) throw new Error('Expired session');
  return data;
}
export function sameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin || origin !== new URL(process.env.APP_URL || request.url).origin) throw new Error('Request origin is not allowed.');
}
export class RateLimitExceededError extends Error {}

export async function limit(request: Request, key: string, max = 15, timeoutMs?: number) {
  const ip = (request.headers.get('x-forwarded-for')?.split(',')[0] || 'local').trim();
  const minute = Math.floor(Date.now() / 60000);
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const database = await (timeoutMs === undefined ? db() : Promise.race([
    db(),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Rate limit database connection timed out.')), timeoutMs);
    })
  ])).finally(() => clearTimeout(timer));
  const remaining = timeoutMs === undefined ? undefined : timeoutMs - (Date.now() - startedAt);
  if (remaining !== undefined && remaining <= 0) throw new Error('Rate limit database connection timed out.');
  const result = await database.collection<{
    _id: string;
    count: number;
    expiresAt: Date;
  }>('rate_limits').findOneAndUpdate({
    _id: hash(ip + key + minute)
  }, {
    $inc: {
      count: 1
    },
    $setOnInsert: {
      expiresAt: new Date(Date.now() + 120000)
    }
  }, {
    upsert: true,
    returnDocument: 'after',
    ...(remaining !== undefined && { timeoutMS: remaining })
  });
  if ((result?.count || 0) > max) throw new RateLimitExceededError('Too many requests. Please try again in a minute.');
}
export function failure(e: unknown) {
  const text = e instanceof Error ? e.message : 'Request failed';
  const known = /Unauthorized|Forbidden|configured|setup|Unknown|valid|allowed|Too many|missing|matching|not found|Payment|upload|file|Files|documents|transition|paid|limit|Lagos|Select|confirm/i.test(text);
  return NextResponse.json({
    error: known ? text : 'We couldn’t complete this request. Please try again.'
  }, {
    status: text === 'Unauthorized' ? 401 : text === 'Forbidden' ? 403 : /Too many/.test(text) ? 429 : /setup|configured/.test(text) ? 503 : 400
  });
}
export function requireCheckout() {
  const mode = configuredPaymentMode();
  if (!mode) throw new Error('Paystack checkout is not configured yet.');
  return mode;
}
export async function indexes() {
  await db();
}
