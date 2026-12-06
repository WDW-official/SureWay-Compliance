import { companyView, pilotFailure, pilotResponse, requireCompany, updateCompany } from '@/lib/corporate-accounts';
import { CorporatePilotError, mergeFleet } from '@/lib/corporate-pilot';
import { readFleetWorkbook, workbookLimit } from '@/lib/corporate-workbook';
import { limit, sameOrigin } from '@/lib/server';

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const company = await requireCompany(true);
    await limit(request, 'corporate-fleet-' + company._id, 5);
    if (Number(request.headers.get('content-length')) > workbookLimit + 4096) {
      throw new CorporatePilotError('The Excel workbook must be 512 KB or smaller.', 413);
    }
    const reader = request.body?.getReader();
    if (!reader) throw new CorporatePilotError('Select an Excel workbook.');
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > workbookLimit) {
          await reader.cancel();
          throw new CorporatePilotError('The Excel workbook must be 512 KB or smaller.', 413);
        }
        chunks.push(chunk.value);
      }
    } finally {
      reader.releaseLock();
    }
    const fleet = await readFleetWorkbook(Buffer.concat(chunks));
    const updated = await updateCompany(company, { fleet: mergeFleet(company.fleet, fleet) });
    return pilotResponse(companyView(updated));
  } catch (error) { return pilotFailure(error); }
}
