import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { GET, POST } from '../app/api/admin/corporate/route';
import { readRegisterConfig } from '../lib/corporate-register';
import { refreshCorporateRegister } from '../lib/corporate-sync';
import { readGoogleSheet, SheetsAccessError } from '../lib/google-sheets';

const [register] = readRegisterConfig(JSON.stringify([{
  clientId: 'client-a', name: 'Test register', spreadsheetId: 'spreadsheet_fixture', sheetId: 42, headerRow: 3,
  columns: { vehicleId: 'V', documentId: 'D', documentType: 'T', expiry: 'E' },
  versions: { mode: 'current-only' }
}]));
const values = [['V', 'D', 'T', 'E'], ['vehicle-1', 'doc-1', 'Licence', '2026-12-10']];

test('requests a read-only token and reads the configured stable tab ID', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  process.env.GOOGLE_SHEETS_CLIENT_EMAIL = 'fixture@example.invalid';
  process.env.GOOGLE_SHEETS_PRIVATE_KEY = privateKey;
  let requests = 0;
  const stub: typeof fetch = async (url, options) => {
    requests++;
    if (requests === 1) {
      assert.equal(String(url), 'https://oauth2.googleapis.com/token');
      const jwt = (options?.body as URLSearchParams).get('assertion')!;
      const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
      assert.equal(claims.scope, 'https://www.googleapis.com/auth/spreadsheets.readonly');
      assert.equal(claims.iss, 'fixture@example.invalid');
      return Response.json({ access_token: 'test-token', expires_in: 3600 });
    }
    assert.equal(String(url), 'https://sheets.googleapis.com/v4/spreadsheets/spreadsheet_fixture/values:batchGetByDataFilter');
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer test-token');
    const params = JSON.parse(String(options?.body));
    assert.deepEqual(params.dataFilters, [{ gridRange: { sheetId: 42, startRowIndex: 2 } }]);
    assert.equal(params.valueRenderOption, 'UNFORMATTED_VALUE');
    return Response.json({ valueRanges: [{ valueRange: { values } }] });
  };
  assert.deepEqual(await readGoogleSheet(register, stub), values);
  assert.equal(requests, 2);
  await assert.rejects(readGoogleSheet(register, async () => new Response(null, { status: 403 })), SheetsAccessError);
});

test('sync handles concurrent refresh, cooldown, transient failure and revoked access', async () => {
  type CacheAdapter = Parameters<typeof refreshCorporateRegister>[0];
  type Entry = NonNullable<Awaited<ReturnType<CacheAdapter['findOne']>>>;
  let entry: Entry | null = null;
  const adapter: CacheAdapter = {
    findOne: async () => structuredClone(entry),
    updateOne: async (query, update) => {
      if (query.lease && query.lease !== entry?.lease) return;
      if (typeof query._id !== 'string') assert.fail('Expected a cache key');
      entry = { ...entry, ...update.$set, _id: query._id };
      for (const key of Object.keys(update.$unset ?? {})) delete entry[key as keyof Omit<Entry, '_id'>];
    }
  };
  let finishRead: (result: string[][]) => void = () => {};
  let started: () => void = () => {};
  const reading = new Promise<void>(resolve => { started = resolve; });
  const first = refreshCorporateRegister(adapter, register, false, async () => {
    started();
    return new Promise(resolve => { finishRead = resolve; });
  });
  await reading;
  const concurrent = await refreshCorporateRegister(adapter, register, true, async () => assert.fail('duplicate fetch'));
  assert.equal(concurrent.sync.state, 'refreshing');
  finishRead(values);
  const success = await first;
  assert.equal(success.snapshot?.rows.length, 1);
  assert.ok(success.sync.lastSuccess);
  assert.equal((await refreshCorporateRegister(adapter, register, true, async () => assert.fail('cooldown bypassed'))).sync.state, 'current');

  const ageAttempt = () => {
    assert.ok(entry);
    entry.lastAttempt = new Date(0);
  };
  ageAttempt();
  const offline = await refreshCorporateRegister(adapter, register, true, async () => { throw new Error('server detail'); });
  assert.equal(offline.sync.stale, true);
  assert.equal(offline.sync.lastSuccess, success.sync.lastSuccess);
  assert.equal(offline.snapshot?.rows.length, 1);
  assert.doesNotMatch(offline.sync.error ?? '', /server detail/);

  ageAttempt();
  const revoked = await refreshCorporateRegister(adapter, register, true, async () => { throw new SheetsAccessError('No workbook access'); });
  assert.equal(revoked.snapshot, undefined);
  ageAttempt();
  assert.equal((await refreshCorporateRegister(adapter, register, true, async () => { throw new Error('offline'); })).snapshot, undefined);
  ageAttempt();
  const restored = await refreshCorporateRegister(adapter, register, true, async () => [values[0]]);
  assert.equal(restored.snapshot?.rows.length, 0);
  assert.equal(restored.sync.error, null);
});

test('both admin routes require staff authentication before consulting a workbook', async () => {
  const req = new Request('http://localhost/api/admin/corporate?client=client-a');
  assert.equal((await GET(req)).status, 401);
  assert.equal((await POST(req)).status, 401);
});
