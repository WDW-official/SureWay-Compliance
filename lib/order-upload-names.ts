import { insuranceLabels, services, uploadKindLabels, uploadKinds } from './catalog';
import type { StoredFile } from './files';

type OrderUpload = StoredFile & { documentType?: string; serviceId?: string; originalName?: string };

export function nameOrderUploads<T extends OrderUpload>(files: readonly T[], plate: unknown, insuranceKind?: unknown) {
  const plateKey = (typeof plate === 'string' ? plate.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 30) : '') || 'Unknown-plate';
  const insuranceName = insuranceKind === 'third-party' || insuranceKind === 'comprehensive'
    ? insuranceLabels[insuranceKind] : 'Motor vehicle insurance';
  const counts = new Map<string, number>();

  return files.map(file => {
    const extension = /\.(pdf|jpg|png)$/i.exec(file.publicId)?.[1].toLowerCase();
    if (!extension) return { ...file, originalName: file.originalName ?? file.name };

    const kind = uploadKinds.find(kind => kind === file.documentType);
    const serviceName = file.serviceId === 'insurance' ? insuranceName : services.find(service => service.id === file.serviceId)?.name;
    const label = kind && kind !== 'other' ? uploadKindLabels[kind]
      : serviceName ? `${serviceName} supporting document` : 'Supporting document';
    const slot = label.replace(/\b(?!of\b)[a-z]/g, char => char.toUpperCase()).replace(/[^A-Za-z0-9]+/g, '-');
    const stem = `${plateKey}-${slot}`;
    const key = `${stem}.${extension}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return { ...file, originalName: file.originalName ?? file.name, name: count === 1 ? key : `${stem}-${count}.${extension}` };
  });
}
