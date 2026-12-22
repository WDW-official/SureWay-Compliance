import { insuranceLabels, services } from './catalog';

export const vendorServices = [
  ...services.map(({id, name}) => ({ id, name })),
  { id: 'third-party', name: insuranceLabels['third-party'] },
  { id: 'comprehensive', name: insuranceLabels.comprehensive }
];
export type Vendor = {
  id: string; revision: number; name: string; contact: string; whatsapp: string; email: string;
  services: string[]; turnaroundDays: number; active: boolean;
};
export const checkLabels = {
  readability: 'Documents are complete and readable',
  plate: 'Registration number matches',
  make: 'Make and model match',
  colour: 'Colour matches where shown',
  insurance: 'Previous insurance type and policy details match',
  speed: 'Previous speed limiter certificate and expiry checked',
  value: 'Declared vehicle value and premium checked'
};
export type Check = keyof typeof checkLabels;
export type Finding = 'match' | 'mismatch' | 'unreadable' | 'manual' | 'not_applicable';
export type Assignment = { service: string; vendorId: string; revision: number };
export type Verification = {
  state: 'held' | 'approved'; at: string; by: string; staffName: string; note: string;
  assignments: (Assignment & { vendorName: string })[];
};
export type Report = {
  fingerprint: string; services: string[]; checks: Check[]; results: Partial<Record<Check, Finding>>;
  outcome: 'Verified' | 'Correction required' | 'Unreadable document' | 'Manual review required';
  missing: string[]; reviewedFiles: boolean; summary?: string; agentState?: string;
};
