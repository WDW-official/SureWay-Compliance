import 'server-only';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { cookies } from 'next/headers';
import { db, sign, unsign } from './server';
import { staffPermissions, type StaffRole, type StaffSession } from './staff-permissions';

const derive = promisify(scrypt);
export const initialStaffId = 'initial-super-admin';
type Staff = {
  _id: string;
  name: string;
  email: string;
  role: StaffRole;
  active: boolean;
  passwordHash: string;
  sessionVersion: number;
  createdAt: Date;
  createdBy: string;
  updatedAt?: Date;
  updatedBy?: string;
};

let index: Promise<string> | undefined;
export async function staffCollection() {
  const staff = (await db()).collection<Staff>('staff');
  index ??= staff.createIndex({ email: 1 }, { unique: true }).catch(error => {
    index = undefined;
    throw error;
  });
  await index;
  return staff;
}

export async function staffIsConfigured() {
  return Boolean(await (await db()).collection<Staff>('staff').findOne({ _id: initialStaffId }, { projection: { _id: 1 } }));
}

export async function hashStaffPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await derive(password, salt, 64) as Buffer).toString('hex');
}

export async function matchesStaffPassword(password: string, stored?: string) {
  const [salt, hash] = (stored ?? '00000000000000000000000000000000:').split(':');
  const candidate = await derive(password, salt, 64) as Buffer;
  const expected = Buffer.from(hash ?? '', 'hex');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export async function setStaffCookie(id?: string, sessionVersion = 0) {
  (await cookies()).set('sureway-admin', sign({
    role: id ? 'staff' : 'admin',
    ...(id && { sub: id, sessionVersion }),
    exp: Date.now() + 28800000
  }), { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: 28800 });
}

export async function requireStaff(permission?: StaffSession['permissions'][number]): Promise<StaffSession> {
  let value: Record<string, unknown>;
  try {
    const cookie = (await cookies()).get('sureway-admin')?.value;
    if (!cookie) throw new Error();
    value = unsign(cookie);
    if (typeof value.exp !== 'number') throw new Error();
  } catch {
    throw new Error('Unauthorized');
  }

  let session: StaffSession;
  if (value.role === 'admin' && !await staffIsConfigured()) {
    session = { id: 'setup', name: 'Workspace setup', role: 'super-admin', permissions: ['staff'], bootstrap: true };
  } else if (value.role === 'staff' && typeof value.sub === 'string' && typeof value.sessionVersion === 'number') {
    const record = await (await db()).collection<Staff>('staff').findOne(
      { _id: value.sub, active: true, sessionVersion: value.sessionVersion },
      { projection: { name: 1, role: 1 } }
    );
    if (!record) throw new Error('Unauthorized');
    session = { id: record._id, name: record.name, role: record.role, permissions: staffPermissions(record.role), bootstrap: false };
  } else {
    throw new Error('Unauthorized');
  }
  if (permission && !session.permissions.includes(permission)) throw new Error('Forbidden');
  return session;
}
