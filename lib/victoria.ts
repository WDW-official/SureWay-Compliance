import 'server-only';
import type { StaffSession } from './staff-permissions';

export function isVictoria(staff: StaffSession) {
  return staff.permissions.includes('orders:approve') && !!staff.id &&
    staff.id === process.env.SUREWAY_VICTORIA_STAFF_ID?.trim();
}
