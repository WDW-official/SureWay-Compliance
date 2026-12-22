export const staffPasswordMinLength = 7;
export const staffPasswordMaxLength = 128;

export const staffRoles = ['super-admin', 'management', 'operations', 'finance', 'qa', 'technical'] as const;
export type StaffRole = typeof staffRoles[number];
export const staffRoleLabels: Record<StaffRole, string> = {
  'super-admin': 'Super admin',
  management: 'Management approver',
  operations: 'Operations reviewer',
  finance: 'Finance',
  qa: 'Quality assurance',
  technical: 'Technical admin'
};

type Permission = 'orders:approve' | 'vendors:manage' | 'dashboard' | 'orders:read' | 'orders:write' | 'documents:review' | 'documents:release' | 'documents:download' | 'enquiries' | 'notifications' | 'refunds' | 'staff' | 'agent:sandbox';
const grants: Record<StaffRole, readonly Permission[]> = {
  'super-admin': ['orders:approve', 'vendors:manage', 'dashboard', 'orders:read', 'orders:write', 'documents:review', 'documents:release', 'documents:download', 'enquiries', 'notifications', 'refunds', 'staff', 'agent:sandbox'],
  management: ['orders:approve', 'vendors:manage', 'dashboard', 'orders:read', 'documents:release', 'enquiries'],
  operations: ['dashboard', 'orders:read', 'orders:write', 'enquiries'],
  finance: ['dashboard', 'orders:read', 'refunds'],
  qa: ['dashboard', 'orders:read', 'documents:review'],
  technical: ['dashboard', 'notifications']
};

export type StaffSession = {
  id: string;
  name: string;
  role: StaffRole;
  permissions: readonly Permission[];
};

export function staffPermissions(role: StaffRole) {
  return grants[role];
}
