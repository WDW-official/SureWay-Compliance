import 'server-only';
import { corporateAgentConfig } from './openai-hosted-agent';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { db, randomToken, sign, unsign, RateLimitExceededError } from './server';
import { hashStaffPassword, matchesStaffPassword } from './staff';
import {
  batchLimit, CorporatePilotError, fleetLimit, fleetReport, isVehicleReserved,
  type FleetVehicle, type CorporateBatch
} from './corporate-pilot';

const cookieName = 'sureway-company';
const lifetime = 8 * 3600;
export const corporateReference = z.string().regex(/^[a-f0-9]{48}$/);
export const representativeEmail = z.string().trim().toLowerCase().max(200).pipe(z.email());

export type Company = {
  _id: string; name: string; representativeName: string; email: string;
  state: 'pending' | 'approved'; revision: number; sessionVersion: number; passwordHash: string;
  createdAt: Date; verifiedAt?: Date; verifiedBy?: string; rateKobo?: number;
  fleet: FleetVehicle[]; batches: CorporateBatch[];
};

let emailIndex: Promise<string> | undefined;
export async function companyCollection() {
  const companies = (await db()).collection<Company>('corporate_accounts');
  emailIndex ??= companies.createIndex({ email: 1 }, { unique: true }).catch(error => {
    emailIndex = undefined;
    throw error;
  });
  await emailIndex;
  return companies;
}

async function putCompanyCookie(company: Pick<Company, '_id' | 'sessionVersion'>) {
  (await cookies()).set(cookieName, sign({
    role: 'company', sub: company._id, version: company.sessionVersion, exp: Date.now() + lifetime * 1000
  }), { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: lifetime });
}

export async function signOutCompany() {
  (await cookies()).delete(cookieName);
}

export async function registerCompany(input: { name: string; representativeName: string; email: string; password: string }) {
  const companies = await companyCollection();
  const { password, ...profile } = input;
  const company: Company = {
    ...profile, _id: randomToken(), state: 'pending', revision: 0, sessionVersion: 0,
    passwordHash: await hashStaffPassword(password), createdAt: new Date(), fleet: [], batches: []
  };
  try { await companies.insertOne(company); }
  catch (error) {
    if (typeof error === 'object' && error && 'code' in error && error.code === 11000) {
      throw new CorporatePilotError('There is already a corporate account for this email. Sign in to continue.', 409);
    }
    throw error;
  }
  await putCompanyCookie(company);
  return company;
}

export async function signInCompany(email: string, password: string) {
  const company = await (await companyCollection()).findOne({ email });
  if (!await matchesStaffPassword(password, company?.passwordHash) || !company) {
    throw new CorporatePilotError('Invalid email or password.', 401);
  }
  await putCompanyCookie(company);
  return company;
}

export async function requireCompany(approved = false) {
  let session: Record<string, unknown>;
  try { session = unsign((await cookies()).get(cookieName)?.value ?? ''); }
  catch { throw new Error('Unauthorized'); }
  if (session.role !== 'company' || !corporateReference.safeParse(session.sub).success ||
      typeof session.version !== 'number' || typeof session.exp !== 'number') throw new Error('Unauthorized');
  const company = await (await companyCollection()).findOne({
    _id: String(session.sub), sessionVersion: session.version
  });
  if (!company) throw new Error('Unauthorized');
  if (approved && company.state !== 'approved') throw new CorporatePilotError('SureWay must approve your company account first.', 403);
  return company;
}

export function companySummary(company: Company) {
  return { id: company._id, name: company.name, representativeName: company.representativeName,
    email: company.email, state: company.state, revision: company.revision, rateKobo: company.rateKobo };
}

export function companyView(company: Company, staff = false) {
  const report = fleetReport(company.fleet);
  return {
    ...companySummary(company), counts: report.counts, aiSummaryAvailable: Boolean(corporateAgentConfig()),
    fleet: report.rows.map(row => ({ ...row, reserved: isVehicleReserved(company.batches, row.id) })),
    batches: company.batches.map(({ authorizedBy, withdrawnBy, creditRef, ...batch }) => staff
      ? { ...batch, authorizedBy, withdrawnBy, creditRef }
      : { ...batch, items: batch.items.map(({ startedBy, ...item }) => item) })
  };
}

export async function updateCompany(company: Company, values: Partial<Pick<Company,
  'fleet' | 'batches' | 'state' | 'rateKobo' | 'verifiedAt' | 'verifiedBy'>>) {
  if (values.fleet && values.fleet.length > fleetLimit) throw new CorporatePilotError('The pilot supports up to ' + fleetLimit + ' vehicles per company.', 409);
  if (values.batches && values.batches.length > batchLimit) throw new CorporatePilotError('This company has reached its pilot batch limit.', 409);
  const updated = await (await companyCollection()).findOneAndUpdate(
    { _id: company._id, revision: company.revision },
    { $set: values, $inc: { revision: 1 } }, { returnDocument: 'after' }
  );
  if (!updated) throw new CorporatePilotError('This account changed. Refresh and try again.', 409);
  return updated;
}

export function pilotResponse(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export function pilotFailure(error: unknown) {
  if (error instanceof CorporatePilotError) return pilotResponse({ error: error.message }, error.status);
  if (error instanceof RateLimitExceededError) return pilotResponse({ error: error.message }, 429);
  const message = error instanceof Error ? error.message : '';
  if (message === 'Unauthorized') return pilotResponse({ error: message }, 401);
  if (message === 'Forbidden' || message === 'Request origin is not allowed.') return pilotResponse({ error: message }, 403);
  if (error instanceof SyntaxError) return pilotResponse({ error: 'Check the corporate form details and try again.' }, 400);
  console.error('Corporate request failed', { error: error instanceof Error ? error.name : 'UnknownError' });
  return pilotResponse({ error: 'The corporate service is temporarily unavailable. Try again shortly.' }, 503);
}
