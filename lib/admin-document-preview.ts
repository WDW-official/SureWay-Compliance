import 'server-only';
import { join } from 'node:path';
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { imageSize } from 'image-size';
import { download, type StoredFile } from './files';

const maxBytes = 10 * 1024 * 1024;
const maxImagePixels = 32_000_000;
const previewEdge = 1550;

export class DocumentPreviewError extends Error {
  constructor(message: string, readonly status = 422) { super(message); }
}

export async function fetchPreviewSource(file: StoredFile) {
  if (file.bytes > maxBytes) throw new DocumentPreviewError('This document exceeds the preview size limit.');
  const response = await fetch(download(file, 90).url, { cache: 'no-store', signal: AbortSignal.timeout(18000) });
  if (!response.ok || !response.body) throw new DocumentPreviewError('Could not load the document from private storage.', 502);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new DocumentPreviewError('This document exceeds the preview size limit.');
      }
      chunks.push(Buffer.from(chunk.value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function previewImage(canvas: Canvas, pageCount: number) {
  const context = canvas.getContext('2d');
  const caption = 'SureWay staff preview';
  context.font = 'bold 16px sans-serif';
  const width = context.measureText(caption).width + 20;
  const x = Math.max(0, (canvas.width - width) / 2);
  const y = Math.max(0, canvas.height - 32);
  context.fillStyle = 'rgba(255,255,255,.85)';
  context.fillRect(x, y, width, 26);
  context.fillStyle = '#295c40';
  context.fillText(caption, x + 10, y + 18);
  return { data: new Uint8Array(canvas.toBuffer('image/jpeg', 85)), pageCount };
}

export async function renderDocumentPreview(bytes: Buffer, pageNumber: number) {
  if (bytes.subarray(0, 5).toString() === '%PDF-') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const assets = join(process.cwd(), 'node_modules', 'pdfjs-dist');
    const task = getDocument({
      data: new Uint8Array(bytes), enableXfa: false,
      maxImageSize: maxImagePixels, standardFontDataUrl: join(assets, 'standard_fonts') + '/',
      cMapUrl: join(assets, 'cmaps') + '/', wasmUrl: join(assets, 'wasm') + '/', iccUrl: join(assets, 'iccs') + '/'
    });
    try {
      const pdf = await task.promise;
      if (pageNumber > pdf.numPages) throw new DocumentPreviewError('This page is not in the document.', 404);
      const page = await pdf.getPage(pageNumber);
      const original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, previewEdge / Math.max(original.width, original.height)) });
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
      return previewImage(canvas, pdf.numPages);
    } finally {
      await task.destroy();
    }
  }
  const dimensions = imageSize(bytes);
  if (!['jpg', 'png'].includes(dimensions.type ?? '') || dimensions.width * dimensions.height > maxImagePixels) {
    throw new DocumentPreviewError('This image cannot be previewed at a supported size.');
  }
  if (pageNumber !== 1) throw new DocumentPreviewError('This page is not in the document.', 404);
  const image = await loadImage(bytes);
  const scale = Math.min(1, previewEdge / Math.max(image.width, image.height));
  const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return previewImage(canvas, 1);
}
