import { z } from 'zod';
import { lagosDayStart } from './admin-orders';
import { lagosCalendarDate, renewalDays, type RenewalBand, type RenewalState } from './renewals';
import type { StaffSession } from './staff-permissions';

const identifier = z.string().trim().regex(/^[A-Za-z0-9_-]{1,128}$/);
const header = z.string().trim().min(1).max(120);
const fields = z.object({
  vehicleId: header, documentId: header, documentType: header, expiry: header,
  plate: header.optional(), vehicle: header.optional(), division: header.optional(), location: header.optional()
}).strict();
const registerSchema = z.object({
  clientId: identifier, name: z.string().trim().min(1).max(120),
  staffIds: z.array(identifier).max(100).default([]),
  spreadsheetId: identifier, sheetId: z.number().int().min(0).max(2147483647),
  headerRow: z.number().int().min(1).max(100),
  columns: fields,
  dateOrder: z.enum(['DMY', 'MDY']).optional(),
  versions: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('current-only') }).strict(),
    z.object({ mode: z.literal('status-column'), header, values: z.record(
      z.string().trim().min(1).max(120), z.enum(['current', 'superseded', 'no-expiry'])
    ) }).strict()
  ])
}).strict();

export type CorporateRegister = z.infer<typeof registerSchema>;
type Cell = string | number | boolean | null;
type RegisterRow = {
  vehicleId: string; documentId: string; documentType: string; plate: string;
  vehicle: string; division: string; location: string; expiryDate: string | null;
  sourceRow: number;
};
type IssueCode = 'missing-identity' | 'invalid-status' | 'invalid-expiry' | 'duplicate' | 'conflicting-version';
export type RegisterIssue = { row: number; code: IssueCode };
export type RegisterSnapshot = { rows: RegisterRow[]; issueCount: number; issues: RegisterIssue[] };

export class RegisterError extends Error {}

export function readRegisterConfig(raw: string | undefined): CorporateRegister[] {
  if (!raw?.trim()) return [];
  try {
    const registers = z.array(registerSchema).max(50).parse(JSON.parse(raw));
    if (new Set(registers.map(value => value.clientId)).size !== registers.length ||
        new Set(registers.map(value => value.spreadsheetId)).size !== registers.length) throw new Error();
    for (const register of registers) {
      if (register.versions.mode === 'status-column') {
        const values = Object.entries(register.versions.values);
        if (new Set(values.map(([key]) => key.toLowerCase())).size !== values.length || !values.some(([, state]) => state === 'current')) throw new Error();
      }
      const headers = Object.values(register.columns);
      if (register.versions.mode === 'status-column') headers.push(register.versions.header);
      if (new Set(headers).size !== headers.length) throw new Error();
    }
    return registers;
  } catch {
    throw new RegisterError('Corporate register configuration is invalid. Check the worksheet, header and access settings.');
  }
}

export function accessibleRegisters(registers: CorporateRegister[], staff: StaffSession) {
  if (staff.bootstrap || !staff.permissions.includes('orders:read')) return [];
  return registers.filter(register => staff.role === 'super-admin' || register.staffIds.includes(staff.id));
}

function dateText(year: string, month: string, day: string) {
  return [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
}

export function normalizeSheetDate(cell: Cell | undefined, order?: CorporateRegister['dateOrder']) {
  if (cell == null || cell === '') return { date: null, invalid: false };
  let date = typeof cell === 'string' ? cell.trim() : '';
  if (!date && typeof cell === 'string') return { date: null, invalid: false };
  if (typeof cell === 'number' && cell >= 1 && cell <= 2958465) {
    date = new Date(Date.UTC(1899, 11, 30) + Math.floor(cell) * 86400000).toISOString().slice(0, 10);
  }
  const localized = order && date.match(/^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/);
  if (localized) {
    const [, first, , second, year] = localized;
    date = order === 'DMY' ? dateText(year, second, first) : dateText(year, first, second);
  }
  try {
    lagosDayStart(date);
    return { date, invalid: false };
  } catch {
    return { date: null, invalid: true };
  }
}

export function projectRegister(register: CorporateRegister, values: Cell[][]): RegisterSnapshot {
  const [headers, ...data] = values;
  if (!headers || data.length > 5000) throw new RegisterError(data.length > 5000
    ? 'This register exceeds the 5,000-row limit for one client. Use a dedicated current-document worksheet.'
    : 'The configured worksheet has no header row.');
  const columnIndex = (name: string) => {
    const matches = headers.flatMap((cell, index) => typeof cell === 'string' && cell.trim() === name ? [index] : []);
    if (matches.length !== 1) throw new RegisterError('A mapped worksheet header is missing or repeated. Check the configured headers.');
    return matches[0];
  };
  const positions = new Map(Object.entries(register.columns).map(([field, name]) => [field, columnIndex(name)]));
  const version = register.versions.mode === 'status-column' ? {
    index: columnIndex(register.versions.header),
    values: new Map(Object.entries(register.versions.values).map(([value, status]) => [value.toLowerCase(), status]))
  } : null;
  const text = (cell?: Cell) => typeof cell === 'string' ? cell.trim() : '';
  const seen = new Map<string, { row: RegisterRow; state: RenewalState; blocked: boolean }>();
  const invalidStatusRows = new Set<string>();
  const issueRows = new Set<number>();
  const issues: RegisterIssue[] = [];
  const report = (row: number, code: IssueCode) => {
    issueRows.add(row);
    if (issues.length < 30) issues.push({ row, code });
  };

  data.forEach((values, index) => {
    if (!values.some(cell => cell !== '' && cell != null && (typeof cell !== 'string' || cell.trim()))) return;
    const sourceRow = register.headerRow + index + 1;
    const get = (field: string) => values[positions.get(field) ?? -1];
    const getText = (field: string) => text(get(field));
    const [vehicleId, documentId, documentType] = ['vehicleId', 'documentId', 'documentType'].map(getText);
    if ([vehicleId, documentId, documentType].some(value => !value || value.length > 128 || value.startsWith('#'))) {
      report(sourceRow, 'missing-identity');
      return;
    }

    const state = version ? version.values.get(text(values[version.index]).toLowerCase()) : 'current';
    if (!state) {
      report(sourceRow, 'invalid-status');
      const known = seen.get(documentId);
      if (known) { known.blocked = true; report(known.row.sourceRow, 'invalid-status'); }
      invalidStatusRows.add(documentId);
      return;
    }
    const expiry = normalizeSheetDate(get('expiry'), register.dateOrder);
    if (expiry.invalid && state === 'current') report(sourceRow, 'invalid-expiry');
    const row: RegisterRow = {
      vehicleId, documentId, documentType,
      plate: getText('plate').slice(0, 120), vehicle: getText('vehicle').slice(0, 120),
      division: getText('division').slice(0, 120), location: getText('location').slice(0, 120),
      expiryDate: expiry.date, sourceRow
    };
    const previous = seen.get(documentId);
    if (!previous) {
      const blocked = invalidStatusRows.has(documentId);
      if (blocked) report(sourceRow, 'invalid-status');
      seen.set(documentId, { row, state, blocked });
      return;
    }
    const identical = !previous.blocked && previous.state === state &&
      (Object.keys(row) as (keyof RegisterRow)[]).every(key => key === 'sourceRow' || row[key] === previous.row[key]);
    report(sourceRow, identical ? 'duplicate' : 'conflicting-version');
    if (!identical) {
      previous.blocked = true;
      report(previous.row.sourceRow, 'conflicting-version');
    }
  });

  const current = new Map<string, { row: RegisterRow; state: RenewalState } | null>();
  for (const { row, state, blocked } of seen.values()) {
    if (blocked || state === 'superseded') continue;
    const key = JSON.stringify([row.vehicleId, row.documentType.toLowerCase()]);
    const prior = current.get(key);
    if (prior !== undefined) {
      if (prior) report(prior.row.sourceRow, 'conflicting-version');
      report(row.sourceRow, 'conflicting-version');
      current.set(key, null);
    } else {
      current.set(key, { row, state });
    }
  }
  return {
    rows: [...current.values()].flatMap(item => item?.state === 'current' ? [item.row] : []),
    issueCount: issueRows.size,
    issues
  };
}

export const registerQuery = z.object({
  client: identifier.optional(),
  band: z.enum(['upcoming', 'expired', '0-7', '8-14', '15-30', '31-60', 'unknown', 'all']).default('all'),
  q: z.string().trim().max(100).default(''),
  location: z.string().trim().max(120).default(''),
  page: z.coerce.number().int().positive().max(1000).default(1),
  from: z.string().optional(), to: z.string().optional()
});
export type RegisterQuery = z.infer<typeof registerQuery>;

const bounds = { upcoming: [0, 30], '0-7': [0, 7], '8-14': [8, 14], '15-30': [15, 30], '31-60': [31, 60] } as const;
function inBand(days: number | null, band: RenewalBand) {
  if (band === 'all') return true;
  if (band === 'unknown') return days === null;
  if (days === null) return false;
  if (band === 'expired') return days < 0;
  const [min, max] = bounds[band];
  return days >= min && days <= max;
}

export function summarizeRegister(snapshot: RegisterSnapshot, query: RegisterQuery, now = new Date()) {
  const today = lagosCalendarDate(now);
  const records = snapshot.rows.map(row => ({ ...row, daysRemaining: renewalDays(today, row.expiryDate) }));
  const locations = [...new Set(records.flatMap(row => row.location ? [row.location] : []))].sort();
  const search = query.q.toLowerCase();
  const scoped = records.filter(row =>
    (!search || [row.vehicleId, row.documentId, row.plate, row.vehicle, row.division, row.documentType].some(value => value.toLowerCase().includes(search))) &&
    (!query.location || row.location === query.location) &&
    (!query.from || row.expiryDate !== null && row.expiryDate >= query.from) &&
    (!query.to || row.expiryDate !== null && row.expiryDate <= query.to));
  const filtered = scoped.filter(row => inBand(row.daysRemaining, query.band))
    .sort((a, b) => (a.daysRemaining ?? Infinity) - (b.daysRemaining ?? Infinity) || a.sourceRow - b.sourceRow);
  const pageSize = 25;
  const page = Math.min(query.page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  return {
    counts: {
      vehicles: new Set(scoped.map(row => row.vehicleId)).size, documents: scoped.length,
      upcoming: scoped.filter(row => inBand(row.daysRemaining, 'upcoming')).length,
      expired: scoped.filter(row => inBand(row.daysRemaining, 'expired')).length,
      unknown: scoped.filter(row => inBand(row.daysRemaining, 'unknown')).length
    },
    locations, total: filtered.length, page, pageSize,
    rows: filtered.slice((page - 1) * pageSize, page * pageSize),
    issueCount: snapshot.issueCount, issues: snapshot.issues
  };
}
