import { z } from 'zod';
import { lagosDayStart } from './admin-orders';
import { lagosCalendarDate, renewalDays } from './renewals';
import { vehicleTypes } from './catalog';

export const fleetHeaders = ['Vehicle ID', 'Plate', 'Vehicle type', 'Licence expiry'] as const;
export const fleetLimit = 1000;
export const batchLimit = 30;
export const batchSize = 200;
export const fleetId = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,39}$/);
export const maxRateKobo = 100_000_000;
export const corporateRate = z.number().int().positive().max(maxRateKobo);
export const creditReference = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 ./_-]{2,79}$/);

export type FleetVehicle = { id: string; plate: string; vehicleType: string; expiry: string | null };
export type CorporateItem = FleetVehicle & { status: 'queued' | 'processing'; startedAt?: Date; startedBy?: string };
export type CorporateBatch = {
  id: string; state: 'draft' | 'submitted' | 'authorized' | 'withdrawn'; createdAt: Date;
  rateKobo: number; totalKobo: number; vehicles: FleetVehicle[]; items: CorporateItem[];
  submittedAt?: Date; authorizedAt?: Date; authorizedBy?: string; creditRef?: string;
  withdrawnAt?: Date; withdrawnBy?: string;
};

export class CorporatePilotError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function parseFleetRows(rows: readonly (readonly unknown[])[]): FleetVehicle[] {
  const [headers, ...data] = rows;
  if (!headers || headers.length !== fleetHeaders.length || !fleetHeaders.every((name, index) => headers[index] === name)) {
    throw new CorporatePilotError('Use the four required Excel headers in the order shown.');
  }
  if (data.length > fleetLimit) throw new CorporatePilotError('Each import supports up to ' + fleetLimit + ' fleet rows.');
  const ids = new Set<string>();
  const plates = new Set<string>();
  const vehicles = data.flatMap((row, index) => {
    if (row.every(value => value == null || value === '')) return [];
    const number = index + 2;
    const id = fleetId.safeParse(row[0]);
    const plate = typeof row[1] === 'string' ? row[1].trim().toUpperCase().replace(/\s+/g, ' ') : '';
    const plateKey = plate.replace(/[\s-]/g, '');
    // Existing fleet spreadsheets can still contain the previous category labels.
    const vehicleType = [...vehicleTypes, 'Bus', 'Truck / van'].find(type => type === row[2] && type !== 'Other / not sure');
    if (!id.success || !/^[A-Z0-9 -]{3,30}$/.test(plate) || plateKey.length < 3 || !vehicleType ||
        row.slice(4).some(value => value != null && value !== '')) {
      throw new CorporatePilotError('Row ' + number + ' has an invalid vehicle ID, plate or vehicle type.');
    }
    if (ids.has(id.data) || plates.has(plateKey)) throw new CorporatePilotError('Row ' + number + ' repeats a vehicle ID or plate.');
    ids.add(id.data);
    plates.add(plateKey);
    let expiry: string | null = null;
    if (row[3] != null && row[3] !== '') {
      const candidate = row[3] instanceof Date && Number.isFinite(row[3].getTime())
        ? row[3].toISOString().slice(0, 10) : typeof row[3] === 'string' ? row[3].trim() : '';
      try { lagosDayStart(candidate); expiry = candidate; }
      catch { throw new CorporatePilotError('Row ' + number + ' needs a valid Excel date or YYYY-MM-DD.'); }
    }
    return [{ id: id.data, plate, vehicleType, expiry }];
  });
  if (!vehicles.length) throw new CorporatePilotError('Add at least one vehicle to the workbook.');
  return vehicles;
}

export function fleetReport(vehicles: FleetVehicle[], now = new Date()) {
  const today = lagosCalendarDate(now);
  const counts = { current: 0, upcoming: 0, expired: 0, unknown: 0 };
  const rows = vehicles.map(vehicle => {
    const days = renewalDays(today, vehicle.expiry);
    const status: keyof typeof counts = days === null ? 'unknown' : days < 0 ? 'expired' : days <= 30 ? 'upcoming' : 'current';
    counts[status]++;
    return { ...vehicle, days, status };
  });
  return { counts, rows };
}

export function isVehicleReserved(batches: CorporateBatch[], id: string) {
  return batches.some(batch => batch.state !== 'withdrawn' && batch.vehicles.some(vehicle => vehicle.id === id));
}

export function buildCorporateQuote(
  vehicles: FleetVehicle[], batches: CorporateBatch[], ids: string[], rate: number, id: string, now = new Date()
): CorporateBatch {
  const requested = new Set(ids);
  if (!requested.size || requested.size > batchSize || requested.size !== ids.length) {
    throw new CorporatePilotError('Choose between 1 and ' + batchSize + ' distinct vehicles.');
  }
  const selected = fleetReport(vehicles, now).rows.filter(row => requested.has(row.id));
  if (selected.length !== requested.size || selected.some(row => !['upcoming', 'expired'].includes(row.status) || isVehicleReserved(batches, row.id))) {
    throw new CorporatePilotError('Choose unreserved vehicles with a known due or expired licence.', 409);
  }
  if (!corporateRate.safeParse(rate).success) throw new CorporatePilotError('An approved renewal rate is required.', 409);
  return {
    id, state: 'draft', createdAt: now, rateKobo: rate, totalKobo: rate * selected.length, items: [],
    vehicles: selected.map(({ id, plate, vehicleType, expiry }) => ({ id, plate, vehicleType, expiry }))
  };
}

export function authorizeCorporateQuote(batch: CorporateBatch, fleet: FleetVehicle[], creditRef: string, staffId: string, now = new Date()): CorporateBatch {
  if (batch.state !== 'submitted') throw new CorporatePilotError('The company must submit the quotation before staff authorization.', 409);
  if (!creditReference.safeParse(creditRef).success) throw new CorporatePilotError('Enter the approved corporate credit reference.');
  if (batch.vehicles.some(vehicle => !fleet.some(current =>
    current.id === vehicle.id && current.plate === vehicle.plate && current.vehicleType === vehicle.vehicleType && current.expiry === vehicle.expiry))) {
    throw new CorporatePilotError('The fleet changed after this quote was issued.', 409);
  }
  return { ...batch, state: 'authorized', authorizedAt: now, authorizedBy: staffId, creditRef,
    items: batch.vehicles.map(vehicle => ({ ...vehicle, status: 'queued' })) };
}

export function mergeFleet(existing: FleetVehicle[], imported: FleetVehicle[]) {
  const fleet = [...new Map([...existing, ...imported].map(vehicle => [vehicle.id, vehicle])).values()];
  const uniquePlates = new Set(fleet.map(vehicle => vehicle.plate.replace(/[\s-]/g, '')));
  if (uniquePlates.size !== fleet.length) throw new CorporatePilotError('A vehicle plate already belongs to another fleet ID.', 409);
  return fleet;
}
