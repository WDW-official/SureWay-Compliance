import { z } from 'zod';
import { uploadKinds } from './catalog';
import { orderSchema } from './validation';

export const correctionRequest = z.strictObject({
  reference: z.string().min(1).max(120),
  note: z.string().trim().min(5).max(500)
});

const access = { reference: z.string().max(120), token: z.string().regex(/^[a-f0-9]{48}$/) };
export const correctionAction = z.discriminatedUnion('action', [
  z.strictObject({ ...access, action: z.literal('view') }),
  z.strictObject({
    ...access, action: z.literal('save'),
    make: orderSchema.shape.make, colour: orderSchema.shape.colour, plate: orderSchema.shape.plate,
    name: orderSchema.shape.name, phone: orderSchema.shape.phone, address: orderSchema.shape.address,
    confirmed: z.literal(true),
    replacements: z.array(z.strictObject({ documentType: z.enum(uploadKinds), token: z.string().min(1).max(1500) })).max(3)
  })
]);

export const correctable = {
  customerType: 'b2c', permitEvidenceVersion: 4, status: { $in: ['paid', 'processing'] },
  paidAt: { $type: 'date' as const }, paystackTransactionId: { $type: 'string' as const, $ne: '' },
  documentsCreatedAt: null, 'documents.0': { $exists: false }
};

export function correctionFields(input: Extract<z.infer<typeof correctionAction>, {action:'save'}>, delivery: boolean) {
  const { name, phone, make, colour, plate, address } = input;
  if (delivery && address.length < 10) throw new Error('Enter a valid delivery address.');
  return { name, phone, make, colour, plate: plate.toUpperCase(), address: delivery ? address : '' };
}
