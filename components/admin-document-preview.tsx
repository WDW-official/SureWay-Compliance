'use client';

import { ChevronLeft, ChevronRight, Download, FileText, Minus, Plus, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import AdminSkeleton from './admin-skeleton';

export type PreviewDocument = { id: string; kind: 'upload' | 'output'; name: string };

export default function AdminDocumentPreview({ reference, files, initialFile, canDownload, onClose }: {
  reference: string; files: PreviewDocument[]; initialFile: number; canDownload: boolean; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(initialFile);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [result, setResult] = useState<{ url: string; pages: number; request: string; id: string }>();
  const [error, setError] = useState<{ message: string; request: string }>();
  const [attempt, setAttempt] = useState(0);
  const file = files[index];
  const parameters = new URLSearchParams({ reference, id: file.id, kind: file.kind });
  const endpoint = '/api/admin/orders/document-file?' + parameters;
  const preview = `${endpoint}&action=preview&page=${page}`;
  const request = `${preview}&attempt=${attempt}`;
  const totalPages = result?.id === file.id ? result.pages : null;

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    void fetch(request, { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error || 'Unable to load the preview.');
      }
      if (!response.headers.get('Content-Type')?.startsWith('image/jpeg')) throw new Error('Unable to load the preview.');
      const image = await response.blob();
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(image);
      setResult({ url, pages: Number(response.headers.get('X-Document-Pages')) || 1, request, id: file.id });
    }).catch(error => {
      if (!controller.signal.aborted) setError({ message: error instanceof Error ? error.message : 'Unable to load the preview.', request });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [request, file.id]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return <dialog ref={dialog} className="modal document-preview" aria-labelledby="preview-title" onCancel={event => {
    event.preventDefault(); event.stopPropagation(); close();
  }}>
    <header className="document-preview-header">
      <span className="document-preview-icon"><FileText size={22} aria-hidden="true" /></span>
      <div><h2 id="preview-title">Document preview</h2><p>{file.name}</p></div>
      <button type="button" className="admin-control" onClick={close} aria-label="Close preview"><X size={19} aria-hidden="true" /></button>
    </header>
    {files.length > 1 && <div className="document-preview-files" role="group" aria-label="Order documents">
      {files.map((item, position) => <button key={`${item.kind}-${item.id}`} type="button" aria-pressed={index === position} onClick={() => {
        setIndex(position); setPage(1); setZoom(100);
      }}><FileText size={16} aria-hidden="true" />{item.name}</button>)}
    </div>}
    <div className="document-preview-tools">
      <div className="document-preview-controls" role="group" aria-label="Page controls">
        <button type="button" className="admin-control" onClick={() => setPage(page - 1)} disabled={page === 1} aria-label="Previous page"><ChevronLeft size={18} aria-hidden="true" /></button>
        <span>Page {page}{totalPages && ` / ${totalPages}`}</span>
        <button type="button" className="admin-control" onClick={() => setPage(page + 1)} disabled={!totalPages || page >= totalPages} aria-label="Next page"><ChevronRight size={18} aria-hidden="true" /></button>
      </div>
      <div className="document-preview-controls" role="group" aria-label="Zoom controls">
        <button type="button" className="admin-control" disabled={zoom <= 60} onClick={() => setZoom(zoom - 20)} aria-label="Zoom out"><Minus size={17} aria-hidden="true" /></button>
        <button type="button" className="admin-control document-preview-zoom" disabled={zoom === 100} onClick={() => setZoom(100)} aria-label={`Zoom ${zoom} percent. Reset to 100 percent`}>{zoom}%</button>
        <button type="button" className="admin-control" disabled={zoom >= 200} onClick={() => setZoom(zoom + 20)} aria-label="Zoom in"><Plus size={17} aria-hidden="true" /></button>
      </div>
    </div>
    <div className="document-preview-stage">
      {result?.request === request ? <div className="document-preview-sheet" style={{ width: `${zoom}%` }}>
        {/* The private raster response is fetched with the staff session and displayed from a temporary blob URL. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={result.url} alt={`${file.name}, page ${page}`} draggable={false} />
      </div> : error?.request === request ? <div className="document-preview-error">
        <p className="form-error" role="alert">{error.message}</p>
        <button className="admin-control" type="button" onClick={() => setAttempt(value => value + 1)}>Retry preview</button>
      </div> : <AdminSkeleton variant="form" label="Loading document preview" />}
    </div>
    <footer className="document-preview-footer">
      <p><ShieldCheck size={20} aria-hidden="true" /> Only super admins can download original files.</p>
      {canDownload && <a href={`${endpoint}&action=download`} className="admin-control" target="_blank" rel="noreferrer">
        <Download size={16} aria-hidden="true" /> Download original
      </a>}
      <button type="button" className="admin-control" onClick={close}>Close</button>
    </footer>
  </dialog>;
}
