import { z } from 'zod';
import { limit, randomToken, sameOrigin } from '@/lib/server';
import { batchSize, buildCorporateQuote, CorporatePilotError, fleetId, fleetReport } from '@/lib/corporate-pilot';
import {
  companyView, corporateReference, pilotFailure, pilotResponse, registerCompany, representativeEmail, requireCompany,
  signInCompany, signOutCompany, updateCompany
} from '@/lib/corporate-accounts';
import { corporateAgentConfig, runHostedAgent } from '@/lib/openai-hosted-agent';

export const maxDuration = 40;
const credentials = { email: representativeEmail, password: z.string().min(1).max(128) };
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('login'), ...credentials }),
  z.strictObject({ action: z.literal('register'), ...credentials, password: z.string().min(12).max(128),
    name: z.string().trim().min(2).max(120), representativeName: z.string().trim().min(2).max(100) }),
  z.strictObject({ action: z.literal('logout') }),
  z.strictObject({ action: z.literal('quote'), ids: z.array(fleetId).min(1).max(batchSize) }),
  z.strictObject({ action: z.enum(['submit', 'withdraw']), id: corporateReference }),
  z.strictObject({ action: z.literal('report') })
]);

export async function GET() {
  try { return pilotResponse(companyView(await requireCompany())); }
  catch (error) { return pilotFailure(error); }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const size = Number(request.headers.get('content-length'));
    if (size > 16000) return pilotResponse({ error: 'Corporate request is too large.' }, 413);
    const raw = await request.text();
    if (Buffer.byteLength(raw) > 16000) return pilotResponse({ error: 'Corporate request is too large.' }, 413);
    const parsed = input.safeParse(JSON.parse(raw));
    if (!parsed.success) return pilotResponse({ error: 'Check the corporate form details and try again.' }, 400);
    const body = parsed.data;
    if (body.action === 'logout') { await signOutCompany(); return pilotResponse({ ok: true }); }
    if (body.action === 'login') {
      await limit(request, 'corporate-login', 6);
      return pilotResponse(companyView(await signInCompany(body.email, body.password)));
    }
    if (body.action === 'register') {
      await limit(request, 'corporate-register', 4);
      const { action, ...details } = body;
      return pilotResponse(companyView(await registerCompany(details)), 201);
    }

    const company = await requireCompany(true);
    if (body.action === 'report') {
      const config = corporateAgentConfig();
      if (!config) return pilotResponse({ error: 'The corporate AI summary is unavailable.' }, 503);
      await limit(request, 'corporate-report-' + company._id, 3);
      const { counts } = fleetReport(company.fleet);
      const processing = company.batches.flatMap(batch => batch.items).filter(item => item.status === 'processing').length;
      try {
        const result = await runHostedAgent(
          'Summarize the following corporate vehicle licence statistics in three brief sentences. Use only these counts. ' +
          'Upcoming means due today through 30 days, and processing can overlap expiry categories. Give advice only. ' +
          JSON.stringify({ counts, processing }), config
        );
        return pilotResponse({ summary: result.answer });
      } catch {
        return pilotResponse({ error: 'The agent could not generate a summary. The fleet counts are still available.' }, 502);
      }
    }
    await limit(request, 'corporate-quote-' + company._id, 10);

    if (body.action === 'quote') {
      const quote = buildCorporateQuote(company.fleet, company.batches, body.ids, company.rateKobo ?? 0, randomToken());
      const updated = await updateCompany(company, { batches: [...company.batches, quote] });
      return pilotResponse(companyView(updated), 201);
    }
    const batch = company.batches.find(candidate => candidate.id === body.id);
    if (!batch) throw new CorporatePilotError('Quotation not found.', 404);
    if (body.action === 'submit' && batch.state !== 'draft' ||
        body.action === 'withdraw' && !['draft', 'submitted'].includes(batch.state)) {
      throw new CorporatePilotError('This quotation is unavailable for that action.', 409);
    }
    const change = body.action === 'submit'
      ? { state: 'submitted' as const, submittedAt: new Date() }
      : { state: 'withdrawn' as const, withdrawnAt: new Date() };
    const updated = await updateCompany(company, {
      batches: company.batches.map(candidate => candidate.id === batch.id ? { ...candidate, ...change } : candidate)
    });
    return pilotResponse(companyView(updated));
  } catch (error) {
    return pilotFailure(error);
  }
}
