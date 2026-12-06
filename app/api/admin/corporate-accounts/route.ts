import { z } from 'zod';
import { requireStaff } from '@/lib/staff';
import { limit, sameOrigin } from '@/lib/server';
import { authorizeCorporateQuote, CorporatePilotError, corporateRate, creditReference, fleetId } from '@/lib/corporate-pilot';
import { companyCollection, companyView, corporateReference, pilotFailure, pilotResponse, updateCompany } from '@/lib/corporate-accounts';

const entity = { companyId: corporateReference, revision: z.number().int().nonnegative() };
const input = z.discriminatedUnion('action', [
  z.strictObject({ ...entity, action: z.literal('approve-company'), rateKobo: corporateRate, representativeVerified: z.literal(true) }),
  z.strictObject({ ...entity, action: z.literal('authorize-quote'), id: corporateReference, creditRef: creditReference, creditVerified: z.literal(true) }),
  z.strictObject({ ...entity, action: z.literal('start-item'), id: corporateReference, vehicleId: fleetId })
]);

export async function GET(request: Request) {
  try {
    await requireStaff('staff');
    const collection = await companyCollection();
    const params = new URL(request.url).searchParams;
    if (!params.has('company')) {
      const page = Number(params.get('page') ?? 1);
      if (!Number.isSafeInteger(page) || page < 1 || page > 1000) return pilotResponse({ error: 'Select a valid accounts page.' }, 400);
      const rows = await collection.find({}, { projection: { name: 1, state: 1 } })
        .sort({ state: -1, name: 1, _id: 1 }).skip((page - 1) * 50).limit(51).toArray();
      return pilotResponse({ companies: rows.slice(0, 50).map(company => ({ id: company._id, name: company.name, state: company.state })), hasMore: rows.length > 50 });
    }
    const parsed = corporateReference.safeParse(params.get('company'));
    if (!parsed.success) return pilotResponse({ error: 'Select a valid company.' }, 400);
    const company = await collection.findOne({ _id: parsed.data });
    if (!company) return pilotResponse({ error: 'Company account not found.' }, 404);
    return pilotResponse(companyView(company, true));
  } catch (error) { return pilotFailure(error); }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const actor = await requireStaff('staff');
    await limit(request, 'admin-corporate-pilot-' + actor.id, 15);
    const parsed = input.safeParse(await request.json());
    if (!parsed.success) return pilotResponse({ error: 'Check the company, confirmation and approval details.' }, 400);
    const body = parsed.data;
    const company = await (await companyCollection()).findOne({ _id: body.companyId });
    if (!company) throw new CorporatePilotError('Company account not found.', 404);
    if (body.revision !== company.revision) throw new CorporatePilotError('This account changed. Refresh and review the latest details.', 409);
    if (body.action === 'approve-company') {
      if (company.state !== 'pending') throw new CorporatePilotError('This company is already approved.', 409);
      const updated = await updateCompany(company, {
        state: 'approved', rateKobo: body.rateKobo, verifiedAt: new Date(), verifiedBy: actor.id
      });
      return pilotResponse(companyView(updated, true));
    }
    if (company.state !== 'approved') throw new CorporatePilotError('Approve the company first.', 409);
    const batch = company.batches.find(item => item.id === body.id);
    if (!batch) throw new CorporatePilotError('Quotation not found.', 404);
    let next;
    if (body.action === 'authorize-quote') {
      next = authorizeCorporateQuote(batch, company.fleet, body.creditRef, actor.id);
    } else {
      if (batch.state !== 'authorized' || !batch.items.some(item => item.id === body.vehicleId && item.status === 'queued')) {
        throw new CorporatePilotError('This vehicle has no authorized work item waiting to start.', 409);
      }
      next = { ...batch, items: batch.items.map(item => item.id === body.vehicleId
        ? { ...item, status: 'processing' as const, startedAt: new Date(), startedBy: actor.id } : item) };
    }
    const updated = await updateCompany(company, {
      batches: company.batches.map(batch => batch.id === next.id ? next : batch)
    });
    return pilotResponse(companyView(updated, true));
  } catch (error) { return pilotFailure(error); }
}
