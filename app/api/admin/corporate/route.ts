import { failure, sameOrigin } from '@/lib/server';
import { requireStaff } from '@/lib/staff';
import { lagosDayStart } from '@/lib/admin-orders';
import { accessibleRegisters, readRegisterConfig, registerQuery, RegisterError, summarizeRegister } from '@/lib/corporate-register';
import { loadCorporateRegister } from '@/lib/corporate-sync';
import { workbookLink } from '@/lib/google-sheets';

const headers = { 'Cache-Control': 'private, no-store' };

async function corporate(request: Request, manual: boolean) {
  try {
    const staff = await requireStaff('orders:read');
    if (manual) sameOrigin(request);
    const query = registerQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return Response.json({ error: 'Choose valid register filters.' }, { status: 400, headers });
    const { from, to, client } = query.data;
    if (from) lagosDayStart(from);
    if (to) lagosDayStart(to);
    if (from && to && from > to) return Response.json({ error: 'The end date must be on or after the start date.' }, { status: 400, headers });

    const registers = accessibleRegisters(readRegisterConfig(process.env.GOOGLE_SHEETS_CORPORATE_REGISTERS), staff);
    const register = client ? registers.find(item => item.clientId === client) : registers[0];
    if (client && !register) throw new Error('Forbidden');
    const clients = registers.map(item => ({ id: item.clientId, name: item.name }));
    if (!register) return Response.json({ clients, register: null }, { headers });

    const { snapshot, sync } = await loadCorporateRegister(register, manual);
    return Response.json({
      clients,
      register: {
        id: register.clientId,
        name: register.name,
        workbookUrl: workbookLink(register),
        hasLocations: Boolean(register.columns.location),
        sync,
        report: snapshot ? summarizeRegister(snapshot, query.data) : null
      }
    }, { headers });
  } catch (error) {
    if (error instanceof RegisterError) return Response.json({ error: error.message }, { status: 503, headers });
    const message = error instanceof Error ? error.message : '';
    if (['Unauthorized', 'Forbidden', 'Request origin is not allowed.', 'Enter a valid date.'].includes(message)) {
      const response = failure(error);
      response.headers.set('Cache-Control', headers['Cache-Control']);
      return response;
    }
    return Response.json({ error: 'The corporate register could not be loaded. Try again shortly.' }, { status: 503, headers });
  }
}

export const GET = (request: Request) => corporate(request, false);
export const POST = (request: Request) => corporate(request, true);
