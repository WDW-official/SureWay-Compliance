'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { vendorServices, type Vendor } from '@/lib/verification';
import { ValidatedInput } from './validated-field';

export function useVendors(enabled = true) {
  const [vendors, setVendors] = useState<Vendor[]>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch('/api/admin/vendors', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (!controller.signal.aborted) setVendors(data);
      }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [revision, enabled]);
  return { vendors, error, setError, refresh: () => setRevision(n => n + 1) };
}

export default function VendorManagement() {
  const { vendors, error, setError, refresh } = useVendors();
  const [edit, setEdit] = useState<Vendor | null>();
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [saved, setSaved] = useState('');
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!form.has('services')) return setError('Choose at least one service.');
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/admin/vendors', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...Object.fromEntries(form), active: form.has('active'), services: form.getAll('services'),
          turnaroundDays: Number(form.get('turnaroundDays')), id: edit?.id, revision: edit?.revision })
      });
      if (!response.ok) throw new Error((await response.json()).error);
      setSaved('Vendor saved.');
      setEdit(undefined);
      refresh();
    } catch (error) { setError(error instanceof Error ? error.message : 'Unable to save vendor.'); }
    finally { setBusy(false); }
  }
  const visible = vendors?.filter(v => [v.name, v.contact, v.whatsapp, v.email].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    {edit === undefined ? <>
      <div className="admin-filters vendor-search">
        <label>Find a vendor<input type="search" placeholder="Name, email or phone" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <button className="button button-small" onClick={() => { setEdit(null); setSaved(''); }}>Add vendor</button>
      </div>
      {saved && <p role="status">{saved}</p>}
      {!vendors && !error && <p>Loading vendors…</p>}
      {visible?.length === 0 && <p>{query ? 'No matching vendors.' : 'Register a vendor to start assigning services.'}</p>}
      <div className="admin-leads">{visible?.map(v => <article key={v.id}>
        <span className="admin-status" data-tone={v.active ? 'success' : 'warning'}>{v.active ? 'Active' : 'Inactive'}</span>
        <h3>{v.name}</h3><p>{v.contact} · {v.whatsapp}</p><p>{v.email}</p>
        <p>{vendorServices.filter(item => v.services.includes(item.id)).map(item => item.name).join(', ')}</p>
        <p>Turnaround · {v.turnaroundDays} working days</p>
        <button className="admin-control" onClick={() => { setEdit(v); setSaved(''); }}>Edit vendor</button>
      </article>)}</div>
    </> : <form className="admin-panel stacked-form" onSubmit={save}>
      <h2>{edit ? 'Edit vendor' : 'Add vendor'}</h2>
      <div className="form-grid">
        <label>Vendor name<ValidatedInput required name="name" minLength={2} maxLength={100} defaultValue={edit?.name} /></label>
        <label>Contact person<ValidatedInput required name="contact" minLength={2} maxLength={100} defaultValue={edit?.contact} /></label>
        <label>WhatsApp with country code<ValidatedInput required name="whatsapp" type="tel" pattern="[+][1-9][0-9]{9,14}" placeholder="+2348012345678" defaultValue={edit?.whatsapp} /></label>
        <label>Email<ValidatedInput required name="email" type="email" maxLength={200} defaultValue={edit?.email} /></label>
        <label>Turnaround in working days<ValidatedInput required name="turnaroundDays" type="number" min={1} max={365} defaultValue={edit?.turnaroundDays} /></label>
      </div>
      <fieldset className="verification-checks"><legend>Supported services</legend>
        {vendorServices.map(item => <label key={item.id}><input type="checkbox" name="services" value={item.id} defaultChecked={edit?.services.includes(item.id)} />{item.name}</label>)}
      </fieldset>
      <label className="checkbox-label"><input type="checkbox" name="active" defaultChecked={edit?.active ?? true} />Active and available for assignments</label>
      {edit && <p>Saving changes will require fresh approval for pending assignments to this vendor.</p>}
      <div className="admin-filters"><button className="button button-small" disabled={busy}>Save vendor</button>
        <button type="button" disabled={busy} className="admin-control" onClick={() => { setEdit(undefined); setError(''); }}>Cancel</button></div>
    </form>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </>;
}
