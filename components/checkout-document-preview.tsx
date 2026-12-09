'use client';

import { FileText } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentLoadingTask, PDFWorker, RenderTask } from 'pdfjs-dist';

export default function CheckoutDocumentPreview({ file }: { file: File }) {
  const isPdf = /\.pdf$/i.test(file.name);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [imageUrl, setImageUrl] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');

  useEffect(() => {
    if (!isPdf) {
      const url = URL.createObjectURL(file);
      setImageUrl(url);
      return () => URL.revokeObjectURL(url);
    }

    let cancelled = false;
    const workerEvents = new AbortController();
    let worker: Worker | undefined;
    let pdfWorker: PDFWorker | undefined;
    let document: PDFDocumentLoadingTask | undefined;
    let render: RenderTask | undefined;
    async function preview() {
      try {
        const [pdf, bytes] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), file.arrayBuffer()]);
        if (cancelled || !canvas.current) return;
        const surface = canvas.current;
        const port = new Worker(new URL('./checkout-pdf-worker.ts', import.meta.url), { type: 'module' });
        worker = port;
        pdfWorker = pdf.PDFWorker.create({ port });
        const loadingTask = pdf.getDocument({ data: new Uint8Array(bytes), worker: pdfWorker, stopAtErrors: true });
        document = loadingTask;
        const interrupted = new Promise<never>((_, reject) => {
          port.addEventListener('error', () => reject(new Error('PDF preview worker failed')), { signal: workerEvents.signal });
          workerEvents.signal.addEventListener('abort', () => reject(new Error('PDF preview closed')), { once: true });
          loadingTask.onPassword = () => reject(new Error('PDF preview requires a password'));
        });
        const page = await Promise.race([loadingTask.promise.then(file => file.getPage(1)), interrupted]);
        if (cancelled) return;
        const original = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 240 / Math.max(original.width, original.height) });
        surface.width = Math.ceil(viewport.width);
        surface.height = Math.ceil(viewport.height);
        render = page.render({ canvas: surface, viewport });
        await Promise.race([render.promise, interrupted]);
        if (!cancelled) setStatus('ready');
      } catch {
        if (!cancelled) setStatus('unavailable');
      } finally {
        workerEvents.abort();
        if (document && !document.destroyed) void document.destroy().catch(() => {});
        pdfWorker?.destroy();
        worker?.terminate();
      }
    }
    void preview();
    return () => {
      cancelled = true;
      render?.cancel();
      workerEvents.abort();
    };
  }, [file, isPdf]);

  return (
    <div className="checkout-thumbnail">
      {isPdf && <canvas ref={canvas} hidden={status !== 'ready'} role="img" aria-label={`First page of ${file.name}`} />}
      {!isPdf && imageUrl && status !== 'unavailable' && (
        // A local blob URL can be displayed directly without the image optimizer.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={imageUrl} hidden={status !== 'ready'} alt={`Preview of ${file.name}`} onLoad={() => setStatus('ready')} onError={() => setStatus('unavailable')} />
      )}
      {status !== 'ready' && <span className="checkout-thumbnail-status"><FileText size={17} aria-hidden="true" />{status === 'loading' ? 'Loading preview' : 'Preview unavailable'}</span>}
    </div>
  );
}
