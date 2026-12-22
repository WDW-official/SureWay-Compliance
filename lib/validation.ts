import { z } from 'zod';
import { canOrderOnline, missingPermitUpload, requiredPermitUploads, requestKinds, services, servicesForVehicle, uploadKinds, uploadServiceIds, validVehicleValue, vehicleTypes, vehicleUses } from './catalog';
const phone = z.string().trim().regex(/^\+?[\d\s()-]{10,20}$/, 'Enter a valid phone number').refine(value => { const digits = value.replace(/\D/g, ''); return digits.length >= 10 && digits.length <= 15; }, 'Enter a valid phone number');
const contact = {
  name: z.string().trim().min(2).max(100),
  email: z.email().max(200).transform(value => value.trim().toLowerCase()),
  phone
};
export const orderSchema = z.object({
  ...contact,
  services: z.array(z.enum(services.map(s => s.id))).max(services.length),
  vehicleType: z.enum(vehicleTypes),
  vehicleUse: z.enum(vehicleUses).optional(),
  insurance: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('third-party') }),
    z.object({
      kind: z.literal('comprehensive'),
      vehicleValue: z.number().refine(validVehicleValue, 'Enter a valid vehicle value for comprehensive insurance.')
    })
  ]).optional(),
  requests: z.object({ insurance: z.enum(requestKinds).optional(), cmr: z.enum(requestKinds).optional(), tint: z.enum(requestKinds).optional(), 'speed-limiter': z.enum(requestKinds).optional() }).default({}),
  colour: z.string().trim().min(2).max(50),
  make: z.string().trim().min(2).max(100),
  plate: z.string().trim().min(3).max(30),
  delivery: z.enum(['delivery', 'collection']),
  address: z.string().trim().max(500).default(''),
  channel: z.enum(['email', 'whatsapp', 'both']),
  uploads: z.array(z.object({
    token: z.string().min(1).max(1500),
    documentType: z.enum(uploadKinds),
    serviceId: z.enum(uploadServiceIds).optional()
  })).max(10).default([]),
  documentsBelongToVehicle: z.boolean().default(false),
  aiDocumentReviewConsent: z.boolean().default(false),
  quotedTotalKobo: z.number().int().positive(),
  consent: z.literal(true)
}).superRefine((order, context) => {
  const issue = (field: string, message: string) => context.addIssue({ code: 'custom', path: [field], message });
  if (!order.services.length && !order.insurance) issue('services', 'Select at least one document or an insurance option.');
  if (!canOrderOnline(order.vehicleType, order.vehicleUse)) issue('vehicleType', 'Choose a vehicle category available for this use.');
  else {
    const available = servicesForVehicle(order.vehicleType, order.vehicleUse);
    if (order.services.some(id => !available.some(service => service.id === id))) {
      issue('services', 'Choose documents available for this vehicle category.');
    }
  }
  if (order.services.length && order.delivery === 'delivery' && order.address.length < 10) {
    issue('address', 'Enter a Lagos delivery address');
  }
  const { permits, kinds } = requiredPermitUploads(order.services, order.requests, undefined, order.insurance);
  if (order.uploads.some(file => file.serviceId && (file.documentType !== 'other' ||
    (file.serviceId === 'insurance' ? !order.insurance : !order.services.includes(file.serviceId))))) {
    issue('uploads', 'Attach supporting documents to a service in this order.');
  }
  const typed = order.uploads.filter(file => file.documentType !== 'other');
  if (typed.some(file => !kinds.includes(file.documentType)) || new Set(typed.map(file => file.documentType)).size !== typed.length) {
    issue('uploads', 'Use each required upload slot once.');
  }
  if (new Set(order.uploads.map(file => file.token)).size !== order.uploads.length) issue('uploads', 'Upload each document only once.');
  if (permits.some(id => !order.requests[id]) || (order.insurance && !order.requests.insurance)) {
    issue('requests', 'Select new or renewal for each application.');
  } else if (kinds.length) {
    const missing = missingPermitUpload(kinds, order.uploads);
    if (missing) {
      issue('uploads', missing);
    } else if (kinds.length && !order.documentsBelongToVehicle) {
      issue('documentsBelongToVehicle', 'Confirm the uploaded documents belong to this vehicle.');
    }
  }
});
export const enquirySchema = z.object({
  ...contact,
  kind: z.enum(['fleet', 'registration', 'support']),
  company: z.string().trim().max(150).default(''),
  fleetSize: z.coerce.number().int().min(1).max(100000).optional(),
  documents: z.array(z.string().max(100)).max(10).default([]),
  message: z.string().trim().max(3000).default(''),
  consent: z.literal(true)
}).refine(v => v.kind !== 'fleet' || v.company.length > 1 && !!v.fleetSize, {
  message: 'Enter your organization and fleet size'
});
