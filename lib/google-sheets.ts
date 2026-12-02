import 'server-only';
import { createSign } from 'node:crypto';
import { z } from 'zod';
import { RegisterError, type CorporateRegister } from './corporate-register';

const tokenUrl = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const tokenResponse = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() });
const sheetResponse = z.object({
  valueRanges: z.array(z.object({
    valueRange: z.object({ values: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))).default([]) })
  })).length(1)
});

export class SheetsAccessError extends RegisterError {}

let tokenCache: { value: string; expiresAt: number } | undefined;
let tokenRequest: Promise<string> | undefined;
async function getToken(request: typeof fetch) {
  const email = process.env.GOOGLE_SHEETS_CLIENT_EMAIL;
  const key = process.env.GOOGLE_SHEETS_PRIVATE_KEY;
  if (!email || !key) throw new SheetsAccessError('The Google Sheets reader credentials are not configured.');
  if (tokenCache && tokenCache.expiresAt > Date.now()) return tokenCache.value;
  tokenRequest ??= (async () => {
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({ iss: email, scope, aud: tokenUrl, iat: now, exp: now + 3600 });
    let signature: string;
    try {
      signature = createSign('RSA-SHA256').update(claims).sign(key.replace(/\\n/g, '\n'), 'base64url');
    } catch {
      throw new SheetsAccessError('The Google Sheets reader private key is invalid.');
    }
    const response = await request(tokenUrl, {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: claims + '.' + signature })
    });
    if (response.status >= 400 && response.status < 500 && response.status !== 429) {
      throw new SheetsAccessError('Google rejected the Sheets reader credentials. Check the service account configuration.');
    }
    if (!response.ok) throw new RegisterError('Google authorization is temporarily unavailable.');
    const token = tokenResponse.safeParse(await response.json());
    if (!token.success) throw new RegisterError('Google authorization returned an invalid response.');
    tokenCache = { value: token.data.access_token, expiresAt: Date.now() + Math.max(0, token.data.expires_in - 60) * 1000 };
    return tokenCache.value;
  })().finally(() => { tokenRequest = undefined; });
  return tokenRequest;
}

async function readBoundedJson(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new RegisterError('Google Sheets returned an empty response.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 5_000_000) {
        await reader.cancel();
        throw new RegisterError('The worksheet is too large to refresh. Use a dedicated current-document worksheet.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

export async function readGoogleSheet(register: CorporateRegister, request = fetch) {
  const token = await getToken(request);
  // The DataFilter uses the stable tab ID, so tab renames do not change the source.
  const response = await request(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(register.spreadsheetId)}/values:batchGetByDataFilter`, {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      dataFilters: [{ gridRange: { sheetId: register.sheetId, startRowIndex: register.headerRow - 1 } }],
      majorDimension: 'ROWS', valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER'
    })
  });
  if ([401, 403, 404].includes(response.status)) {
    if (response.status === 401) tokenCache = undefined;
    throw new SheetsAccessError('The workbook is unavailable to the Sheets reader. Check the workbook, API access and sharing.');
  }
  if (response.status === 400) throw new RegisterError('Google Sheets rejected the configured tab or header row.');
  if (response.status === 429) throw new RegisterError('Google Sheets rate limit reached. Try again shortly.');
  if (!response.ok) throw new RegisterError('Google Sheets is temporarily unavailable.');
  const data = sheetResponse.safeParse(await readBoundedJson(response));
  if (!data.success) throw new RegisterError('Google Sheets returned an unexpected worksheet response.');
  return data.data.valueRanges[0].valueRange.values;
}

export function workbookLink(register: CorporateRegister) {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(register.spreadsheetId)}/edit#gid=${register.sheetId}`;
}
