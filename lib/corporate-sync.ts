import 'server-only';
import { randomUUID, createHash } from 'node:crypto';
import { MongoServerError, type Filter, type UpdateFilter, type UpdateOptions } from 'mongodb';
import { db } from './server';
import { readGoogleSheet, SheetsAccessError } from './google-sheets';
import { projectRegister, RegisterError, type CorporateRegister, type RegisterSnapshot } from './corporate-register';

type Cache = {
  _id: string;
  snapshot?: RegisterSnapshot;
  lastSuccess?: Date;
  lastAttempt?: Date;
  lockUntil?: Date;
  lease?: string;
  error?: string;
  accessError?: boolean;
};
type CacheStorage = {
  findOne: (filter: Filter<Cache>) => Promise<Cache | null>;
  updateOne: (filter: Filter<Cache>, update: UpdateFilter<Cache>, options?: UpdateOptions) => Promise<unknown>;
};

function snapshotKey(register: CorporateRegister) {
  const { clientId, spreadsheetId, sheetId, headerRow, columns, dateOrder, versions } = register;
  return createHash('sha256').update(JSON.stringify({
    clientId, spreadsheetId, sheetId, headerRow, columns, dateOrder, versions
  })).digest('hex');
}

function refreshInterval() {
  const minutes = Number(process.env.GOOGLE_SHEETS_REFRESH_MINUTES ?? 15);
  return Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= 1440 ? minutes * 60000 : 15 * 60000;
}

function status(cache: Cache | null, now: Date) {
  const snapshot = cache?.accessError ? undefined : cache?.snapshot;
  const refreshing = Boolean(cache?.lockUntil && cache.lockUntil > now);
  return {
    snapshot,
    sync: {
      state: refreshing ? 'refreshing' : cache?.error ? 'error' : snapshot ? 'current' : 'waiting',
      stale: Boolean(snapshot && cache?.lastSuccess && (cache.error || (now.getTime() - cache.lastSuccess.getTime()) >= refreshInterval())),
      lastSuccess: cache?.lastSuccess?.toISOString() ?? null,
      lastAttempt: cache?.lastAttempt?.toISOString() ?? null,
      error: cache?.error ?? null,
      refreshAfterMs: refreshInterval()
    }
  };
}

export async function loadCorporateRegister(register: CorporateRegister, manual: boolean) {
  const cache = (await db()).collection<Cache>('corporate_register_cache');
  return refreshCorporateRegister(cache, register, manual, readGoogleSheet);
}

export async function refreshCorporateRegister(
  cache: CacheStorage,
  register: CorporateRegister,
  manual: boolean,
  read: typeof readGoogleSheet
) {
  const key = snapshotKey(register);
  const now = new Date();
  const cooldown = new Date(now.getTime() - 30000);
  const staleBefore = new Date(now.getTime() - refreshInterval());
  const existing = await cache.findOne({ _id: key });
  if (existing?.lockUntil && existing.lockUntil > now ||
      existing?.lastAttempt && existing.lastAttempt > cooldown ||
      !manual && !existing?.error && existing?.lastSuccess && existing.lastSuccess > staleBefore) {
    return status(existing, now);
  }

  const lease = randomUUID();
  try {
    await cache.updateOne({
      _id: key,
      $and: [
        { $or: [{ lockUntil: { $exists: false } }, { lockUntil: { $lte: now } }] },
        { $or: [{ lastAttempt: { $exists: false } }, { lastAttempt: { $lte: cooldown } }] }
      ]
    }, { $set: { lease, lockUntil: new Date(now.getTime() + 45000), lastAttempt: now } }, { upsert: true });
  } catch (error) {
    if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
    return status(await cache.findOne({ _id: key }), new Date());
  }

  let snapshot: RegisterSnapshot;
  try {
    snapshot = projectRegister(register, await read(register));
  } catch (error) {
    await cache.updateOne({ _id: key, lease }, {
      $set: {
        error: error instanceof RegisterError ? error.message : 'Could not refresh the Google Sheet. Try again shortly.',
        ...(error instanceof SheetsAccessError && { accessError: true })
      },
      $unset: { lease: '', lockUntil: '' }
    });
    return status(await cache.findOne({ _id: key }), new Date());
  }
  await cache.updateOne({ _id: key, lease }, {
    $set: { snapshot, lastSuccess: new Date() },
    $unset: { lease: '', lockUntil: '', error: '', accessError: '' }
  });
  return status(await cache.findOne({ _id: key }), new Date());
}
