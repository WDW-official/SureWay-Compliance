export const services = [{
  id: 'vehicle-licence',
  name: 'Vehicle licence',
  description: 'Keep your vehicle licence up to date.',
  category: 'Essentials',
  fee: [4000, 5000, 8000],
  charge: 3500,
  icon: 'document',
  timeframe: '2–3 working days'
}, {
  id: 'roadworthiness',
  name: 'Roadworthiness certificate',
  description: 'Renew your roadworthiness documentation.',
  category: 'Essentials',
  fee: [10000, 12000, 18000],
  commercialFee: [10500, 12500, 20000],
  charge: 3500,
  icon: 'car',
  timeframe: '3–5 working days'
}, {
  id: 'proof-of-ownership',
  name: 'Proof of ownership',
  description: 'Get your vehicle ownership documentation sorted.',
  category: 'Essentials',
  fee: 2500,
  charge: 2500,
  icon: 'person',
  timeframe: '2–3 working days'
}, {
  id: 'hackney',
  name: 'Hackney permit',
  description: 'Permit processing for eligible commercial vehicles.',
  category: 'Commercial',
  fee: 10000,
  charge: 3500,
  icon: 'shield',
  timeframe: '3–5 working days'
}, {
  id: 'tint',
  name: 'Tint permit',
  description: 'For factory-fitted or non-factory tint.',
  category: 'Permits',
  fee: 35000,
  commercialFee: 40000,
  charge: 5000,
  icon: 'shield',
  timeframe: 'Subject to approval'
}, {
  id: 'cmr',
  name: 'Central Motor Registry',
  description: 'Central Motor Registry document processing.',
  category: 'Permits',
  fee: 12000,
  charge: 3500,
  icon: 'document',
  timeframe: '3–5 working days'
}, {
  id: 'heavy-duty-permit',
  name: 'Heavy duty permit',
  description: 'Get help processing a heavy duty permit.',
  category: 'Commercial',
  fee: 15000,
  charge: 3000,
  icon: 'truck'
}, {
  id: 'speed-limiter',
  name: 'Speed limiter',
  description: 'Get help arranging a vehicle speed limiter.',
  category: 'Commercial',
  fee: 18000,
  commercialFee: 20000,
  charge: 3500,
  icon: 'gauge'
}] as const;
export const vehicleTypes = ['Car', 'SUV', 'Pickup', 'Truck', 'Bus/Van', 'Other / not sure'] as const;
export type VehicleType = typeof vehicleTypes[number];
export const vehicleUses = ['Private', 'Commercial'] as const;
export type VehicleUse = typeof vehicleUses[number];
export type Delivery = 'delivery' | 'collection';
export type Insurance = { kind: 'third-party' } | { kind: 'comprehensive'; vehicleValue: number };
export const LAGOS_DELIVERY_FEE = 5000;
export const THIRD_PARTY_PREMIUM = { Private: 15000, Commercial: 20000 } as const;
export const INSURANCE_SERVICE_CHARGE = 3500;
export const COMPREHENSIVE_PERCENT = 5;
export const insuranceLabels = {
  'third-party': 'Third-party insurance',
  comprehensive: 'Comprehensive insurance'
} as const;

export function canOrderOnline(vehicle: VehicleType, use: VehicleUse = 'Private') {
  return vehicle !== 'Other / not sure' && (vehicle !== 'Truck' || use === 'Commercial');
}

export function servicesForVehicle(vehicle: VehicleType, use: VehicleUse = 'Private') {
  if (!canOrderOnline(vehicle, use)) return [];
  const priceIndex = vehicle === 'Car' ? 0 : vehicle === 'SUV' ? 1 : 2;
  return services
    .filter(service => service.id !== 'heavy-duty-permit' || vehicle === 'Bus/Van' || vehicle === 'Truck')
    .map(service => {
      const fee = use === 'Commercial' && 'commercialFee' in service ? service.commercialFee : service.fee;
      return { ...service, fee: typeof fee === 'number' ? fee : fee[priceIndex] };
    });
}

export function validVehicleValue(value: number) {
  const kobo = Math.round(value * 100);
  return Number.isSafeInteger(kobo) && Number(value.toFixed(2)) === value &&
    Math.round(kobo / (100 / COMPREHENSIVE_PERCENT)) > 0;
}

export function calculatePricing(ids: string[], delivery: Delivery, vehicle: VehicleType = 'Car', insurance?: Insurance, use: VehicleUse = 'Private') {
  if (!canOrderOnline(vehicle, use) && (ids.length || insurance)) throw new Error('Choose a vehicle category for an online order.');
  const catalog = servicesForVehicle(vehicle, use);
  const items = [...new Set(ids)].map(id => {
    const service = catalog.find(s => s.id === id);
    if (!service) throw new Error('Unknown service for this vehicle');
    return { id: service.id, name: service.name, fee: service.fee, charge: service.charge };
  });
  if (insurance?.kind === 'comprehensive' && !validVehicleValue(insurance.vehicleValue)) {
    throw new Error('Enter a valid vehicle value for comprehensive insurance.');
  }
  const premiumKobo = insurance?.kind === 'third-party' ? THIRD_PARTY_PREMIUM[use] * 100 :
    insurance?.kind === 'comprehensive' ? Math.round(Math.round(insurance.vehicleValue * 100) / (100 / COMPREHENSIVE_PERCENT)) : 0;
  const documents = items.reduce((sum, item) => sum + item.fee, 0);
  const insuranceCharge = insurance ? INSURANCE_SERVICE_CHARGE : 0;
  const charges = items.reduce((sum, item) => sum + item.charge, insuranceCharge);
  const vat = Math.round(charges * 0.075 * 100) / 100;
  const shipping = items.length && delivery === 'delivery' ? LAGOS_DELIVERY_FEE : 0;
  return {
    items,
    documents,
    charges,
    insuranceCharge,
    premium: premiumKobo / 100,
    vat,
    shipping,
    total: (Math.round((documents + charges + vat + shipping) * 100) + premiumKobo) / 100
  };
}

export const permitIds = ['cmr', 'tint', 'speed-limiter'] as const;
export type PermitId = typeof permitIds[number];
export function isPermit(id: string): id is PermitId {
  return permitIds.some(permit => permit === id);
}
export const requestKinds = ['new', 'renewal'] as const;
export type RequestKinds = Partial<Record<PermitId | 'insurance', typeof requestKinds[number]>>;
export const uploadKinds = ['vehicle-licence', 'proof-of-ownership', 'previous-third-party', 'previous-comprehensive', 'previous-speed-limiter', 'other'] as const;
export type UploadKind = typeof uploadKinds[number];
export const uploadKindLabels: Record<UploadKind, string> = {
  'vehicle-licence': 'Vehicle licence',
  'proof-of-ownership': 'Proof of ownership',
  'previous-third-party': 'Previous third-party insurance certificate',
  'previous-comprehensive': 'Previous comprehensive insurance certificate',
  'previous-speed-limiter': 'Previous speed limiter certificate',
  other: 'Other document'
};

export const permitEvidenceVersion = 4;
export function uploadGuidance(id: string) {
  if (id === 'heavy-duty-permit') return '';
  if (id === 'vehicle-licence') return 'Upload the previous vehicle licence, even if expired.';
  if (id === 'speed-limiter') return 'Vehicle licence required. For renewals, also upload the previous speed limiter certificate.';
  return 'Vehicle licence required.';
}
export const uploadServiceIds = [...services.map(service => service.id), 'insurance'] as const;
export type UploadServiceId = typeof uploadServiceIds[number];

export function requiredPermitUploads(ids: readonly string[], requests: RequestKinds, version = permitEvidenceVersion, insurance?: Insurance) {
  const permits = permitIds.filter(id => ids.includes(id) && (id !== 'speed-limiter' || version >= 3));
  const kinds: UploadKind[] = [];
  if (version >= 4) {
    if (insurance || ids.some(id => id !== 'heavy-duty-permit')) kinds.push('vehicle-licence');
    if (insurance && requests.insurance === 'renewal') {
      kinds.push(insurance.kind === 'third-party' ? 'previous-third-party' : 'previous-comprehensive');
    }
    if (permits.includes('speed-limiter') && requests['speed-limiter'] === 'renewal') kinds.push('previous-speed-limiter');
  } else if (version < 3) {
    // Earlier orders accepted either document for renewal-only requests.
    if (permits.some(id => requests[id] === 'new')) kinds.push(version === 1 ? 'vehicle-licence' : 'proof-of-ownership');
    else kinds.push('proof-of-ownership', 'vehicle-licence');
  } else {
    if (permits.some(id => requests[id] === 'renewal')) kinds.push('vehicle-licence');
    if (permits.some(id => id !== 'speed-limiter' && requests[id] === 'new')) kinds.push('proof-of-ownership');
  }
  return { permits, kinds };
}

export function missingPermitUpload(kinds: readonly UploadKind[], uploads: readonly { documentType: UploadKind }[]) {
  const missing = kinds.find(kind => !uploads.some(file => file.documentType === kind));
  return missing ? `Upload your ${uploadKindLabels[missing].toLowerCase()}.` : '';
}

export const money = (amount: number, decimals = false) => new Intl.NumberFormat('en-NG', {
  style: 'currency',
  currency: 'NGN',
  minimumFractionDigits: decimals ? 2 : 0,
  maximumFractionDigits: 2
}).format(amount);
export const statuses = ['payment_pending', 'paid', 'processing', 'soft_copies_ready', 'ready_for_collection', 'out_for_delivery', 'completed'] as const;
export const statusLabels: Record<string, string> = {
  cancelled: 'Cancelled',
  payment_pending: 'Awaiting payment',
  paid: 'Payment received',
  processing: 'In progress',
  soft_copies_ready: 'Soft copies ready',
  ready_for_collection: 'Ready for collection',
  out_for_delivery: 'Out for delivery',
  completed: 'Completed'
};
