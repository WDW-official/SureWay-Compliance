'use client';

import { useEffect, useState } from 'react';
import { vendorServices } from '@/lib/verification';
import { ValidatedInput } from './validated-field';

type Activity = {
  enabled: boolean;
  events: { _id: string; sender: string; query?: string; reason: string; code?: string; reference?: string; createdAt: string; mediaId?: string }[];
  jobs: { key: string; code: string; task: { kind: string; reference: string; service?: string };
    status: string; lastError?: string; whatsappStatus?: string; createdAt: string; subject: string }[];
};

const date = (at: string) => new Date(at).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' });
export default function Communications({ open }: { open: (reference: string) => void }) {
  const [data, setData] = useState<Activity>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/admin/communications', { signal: controller.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('Unable to load communications.');
      setData(await response.json());
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [revision]);
  async function update(body: object) {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/admin/communications', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error((await response.json()).error || 'Action unavailable.');
      setRevision(value => value + 1);
    } catch (error) { setError(error instanceof Error ? error.message : 'Unable to save.'); }
    finally { setBusy(false); }
  }
  return <>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!data && !error && <p>Loading communications…</p>}
    {data && <>
      {!data.enabled && <p className="info-box">Automatic vendor messaging is disabled or requires configuration.</p>}
      <section className="admin-panel"><h2>Incoming messages requiring review</h2>
        {!data.events.length && <p>No outstanding replies.</p>}
        {data.events.map(event => <article className="admin-file" key={event._id}>
          <strong>+{event.sender} · {date(event.createdAt)} WAT</strong>
          <p>{event.reason} {event.reference} {event.query}</p>
          {event.mediaId && <form className="stacked-form" onSubmit={e => {
            e.preventDefault();
            void update({ action: 'match', id: event._id, code: new FormData(e.currentTarget).get('code') });
          }}>
            <label>Verified return code<ValidatedInput required name="code" defaultValue={event.code} placeholder="SW-R-…" /></label>
            <button className="admin-control" disabled={busy}>Recheck sender and order</button>
          </form>}
          <button className="text-link" disabled={busy} onClick={() => update({ action: 'dismiss', id: event._id })}>Dismiss without attaching</button>
        </article>)}
      </section>
      <section className="admin-panel"><h2>Vendor and customer deliveries</h2>
        {!data.jobs.length && <p>No deliveries recorded yet.</p>}
        {data.jobs.map(job => <article className="admin-file" key={job.key}>
          <h3>{job.subject}</h3>
          <p>{vendorServices.find(service => service.id === job.task.service)?.name} · {date(job.createdAt)} WAT</p>
          {job.code && job.task.kind !== 'release' && <p>Return code · {job.code}</p>}
          <p>Job · {job.status} {job.whatsappStatus && ' · WhatsApp ' + job.whatsappStatus}</p>
          {job.lastError && <p className="form-error">{job.lastError}</p>}
          <button className="admin-control" onClick={() => open(job.task.reference)}>{job.task.reference}</button>
          {job.status === 'failed' && <button className="admin-control" disabled={busy} onClick={() => update({ action: 'retry', key: job.key })}>Retry failed delivery</button>}
        </article>)}
      </section>
    </>}
  </>;
}
