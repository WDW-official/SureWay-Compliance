import type { ReactNode } from 'react';
import type { companyView } from '@/lib/corporate-accounts';
import { money } from '@/lib/catalog';

export type CorporateView = ReturnType<typeof companyView>;
export type PilotBatch = CorporateView['batches'][number];
export const expiryLabels = { current: 'Current', upcoming: 'Due within 30 days', expired: 'Expired', unknown: 'Expiry missing' };
const batchLabels = { draft: 'Draft', submitted: 'Awaiting staff authorization', authorized: 'Authorized', withdrawn: 'Withdrawn' };

export async function portalRequest<T>(url: string, data?: object | File, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    cache: 'no-store', signal,
    ...(data instanceof File ? { method: 'POST', body: data } : data ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    } : {})
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw Object.assign(new Error(result?.error ?? 'The corporate service is unavailable. Try refreshing.'), { status: response.status });
  return result;
}

export function CorporateBatchView({ batch, actions, vehicleAction }: {
  batch: PilotBatch; actions?: ReactNode; vehicleAction?: (vehicle: Pick<PilotBatch['items'][number], 'id' | 'status'>) => ReactNode
}) {
  const vehicles: (PilotBatch['vehicles'][number] & Partial<Pick<PilotBatch['items'][number], 'status'>>)[] = batch.state === 'authorized' ? batch.items : batch.vehicles;
  return <details className="admin-panel">
    <summary>{batchLabels[batch.state]} · {vehicles.length} {vehicles.length === 1 ? 'vehicle' : 'vehicles'} · {money(batch.totalKobo / 100, true)}</summary>
    <p>Vehicle licence renewal · {money(batch.rateKobo / 100, true)} per vehicle</p>
    {'creditRef' in batch && batch.creditRef && <p>Credit reference {batch.creditRef}</p>}
    <div className="admin-table" tabIndex={0}>
      <table aria-label="Quotation vehicles"><thead><tr><th>Vehicle</th><th>Plate</th><th>Licence expiry</th>{batch.state === 'authorized' && <th>Work status</th>}{vehicleAction && <th>Action</th>}</tr></thead>
        <tbody>{vehicles.map(vehicle => <tr key={vehicle.id}><td>{vehicle.id}</td><td>{vehicle.plate}</td><td>{vehicle.expiry ?? 'Unknown'}</td>
          {vehicle.status && <td>{vehicle.status === 'queued' ? 'Queued' : 'Processing'}</td>}
          {vehicleAction && <td>{vehicle.status && vehicleAction({ id: vehicle.id, status: vehicle.status })}</td>}</tr>)}</tbody>
      </table>
    </div>
    {actions}
  </details>;
}
