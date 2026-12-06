import { readSheet } from 'read-excel-file/node';
import { Parser } from 'saxen';
import { fromBuffer, type Entry, type ZipFile } from 'yauzl';
import { CorporatePilotError, fleetLimit, parseFleetRows } from './corporate-pilot';

export const workbookLimit = 512 * 1024;

function validateXml(xml: string) {
  const parser = new Parser();
  const invalid = () => { throw new Error('Invalid workbook XML'); };
  parser.on('error', invalid);
  parser.on('attention', invalid);
  let inWorksheet = false;
  let rowCount = 0;
  let cellCount = 0;
  parser.on('openTag', (name, attributes) => {
    const tag = name.split(':').at(-1);
    if (tag === 'worksheet') inWorksheet = true;
    if (!inWorksheet || (tag !== 'row' && tag !== 'c')) return;
    const { r } = attributes();
    if (tag === 'row') {
      if (++rowCount > fleetLimit + 1 || (r !== undefined && (!/^[1-9]\d{0,3}$/.test(r) || Number(r) > fleetLimit + 1))) invalid();
      cellCount = 0;
    } else {
      if (++cellCount > 4) invalid();
      if (r !== undefined && (!/^[A-D][1-9]\d{0,3}$/.test(r) || Number(r.slice(1)) > fleetLimit + 1)) invalid();
    }
  });
  parser.parse(xml);
}

function openWorkbook(bytes: Buffer) {
  return new Promise<ZipFile>((resolve, reject) => {
    fromBuffer(bytes, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
      if (error) reject(error);
      else resolve(zip);
    });
  });
}

async function validateArchive(bytes: Buffer) {
  const zip = await openWorkbook(bytes);
  const entries = new Set<string>();
  let size = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on('error', reject);
      zip.once('end', resolve);
      zip.on('entry', (entry: Entry) => {
        size += entry.uncompressedSize;
        if (size > 4 * 1024 * 1024 || entries.size >= 80 || entries.has(entry.fileName)) {
          reject(new Error('Workbook exceeds archive limits'));
          return;
        }
        entries.add(entry.fileName);
        if (entry.fileName.endsWith('/')) { zip.readEntry(); return; }
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) { reject(error ?? new Error('Missing entry')); return; }
          const chunks: Buffer[] = [];
          stream.on('error', reject);
          stream.on('data', chunk => chunks.push(chunk));
          stream.once('end', () => {
            try {
              if (!/\.(?:xml|rels)$/i.test(entry.fileName)) throw new Error('Unexpected workbook entry');
              validateXml(Buffer.concat(chunks).toString('utf8'));
              zip.readEntry();
            } catch (error) { reject(error); }
          });
        });
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}

export async function readFleetWorkbook(bytes: Buffer) {
  if (bytes.length > workbookLimit) throw new CorporatePilotError('The Excel workbook must be 512 KB or smaller.', 413);
  try {
    await validateArchive(bytes);
    return parseFleetRows(await readSheet(bytes));
  } catch (error) {
    if (error instanceof CorporatePilotError) throw error;
    throw new CorporatePilotError('Upload a valid .xlsx workbook with up to 1,000 vehicle rows and four columns.');
  }
}
