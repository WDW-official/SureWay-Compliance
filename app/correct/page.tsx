'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { uploadKindLabels, type UploadKind } from '@/lib/catalog';
import { ValidatedInput } from '@/components/validated-field';
import CheckoutDocumentPreview from '@/components/checkout-document-preview';

type Details = {
  note: string; name: string; phone: string; make: string; plate: string; colour: string;
  delivery: boolean; address: string; kinds: UploadKind[];
};

async function correction(action: 'view' | 'save', fields = {}) {
  const params = new URLSearchParams(location.hash.slice(1));
  const response = await fetch('/api/orders/correction', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, reference: params.get('reference'), token: params.get('token'), ...fields })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

export default function CorrectOrder() {
  const [details, setDetails] = useState<Details>();
  const [files, setFiles] = useState<Partial<Record<UploadKind, File>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reference, setReference] = useState('');
  useEffect(() => {
    setReference(new URLSearchParams(location.hash.slice(1)).get('reference') ?? '');
    const reload = () => location.reload();
    window.addEventListener('hashchange', reload);
    correction('view').then(setDetails).catch(error => setError(error.message));
    return () => window.removeEventListener('hashchange', reload);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      const replacements = [];
      for (const [documentType, file] of Object.entries(files)) {
        if (!file) continue;
        const body = new FormData();
        body.append('file', file);
        const response = await fetch('/api/uploads', { method: 'POST', body });
        const upload = await response.json();
        if (!response.ok) throw new Error(upload.error);
        replacements.push({ token: upload.token, documentType });
      }
      await correction('save', { ...fields, replacements, confirmed: true });
      history.replaceState(null, '', location.pathname);
      setSaved(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to save. Please retry.');
    } finally { setBusy(false); }
  }

  return <main className="admin-login correction-form">
    <a href="/" className="eyebrow">SureWay Compliance</a>
    <h1>{saved ? 'Corrections received' : 'Update your order'}</h1>
    {error && <p className="form-error" role="alert">{error}</p>}
    {saved ? <p>Your updated order is ready for review. Your payment and reference are unchanged.</p> :
      !details ? !error && <p>Checking your link…</p> :
      <form className="stacked-form" onSubmit={submit}>
        <strong>{reference}</strong>
        <p className="info-box">{details.note}</p>
        <p>Only change the requested details. Your payment stays the same.</p>
        <label>Full name<ValidatedInput name="name" defaultValue={details.name} required minLength={2} maxLength={100} /></label>
        <label>Phone<ValidatedInput name="phone" type="tel" defaultValue={details.phone} required maxLength={20} pattern="[+]?([ ]*[0-9]){10,15}[ ]*" /></label>
        <label>Vehicle make and model<ValidatedInput name="make" defaultValue={details.make} required minLength={2} maxLength={100} /></label>
        <label>Vehicle colour<ValidatedInput name="colour" defaultValue={details.colour} required minLength={2} maxLength={50} /></label>
        <label>Plate number<ValidatedInput name="plate" defaultValue={details.plate} required minLength={3} maxLength={30} /></label>
        {details.delivery && <label>Delivery address<ValidatedInput name="address" defaultValue={details.address} required minLength={10} maxLength={500} /></label>}
        {!!details.kinds.length && <p>Leave a file blank to keep your existing upload. PDF, JPG or PNG, up to 10 MB each.</p>}
        {details.kinds.map(kind => {
          const file = files[kind];
          return <div key={kind}>
            <label>Replace {uploadKindLabels[kind].toLowerCase()}
              <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={event => {
                const chosen = event.currentTarget.files?.[0];
                if (chosen && (!/\.(pdf|jpe?g|png)$/i.test(chosen.name) || !chosen.size || chosen.size > 10 * 1024 * 1024)) {
                  event.currentTarget.value = '';
                  setError('Choose a non-empty PDF, JPG or PNG up to 10 MB.');
                  setFiles(previous => ({ ...previous, [kind]: undefined }));
                  return;
                }
                setError('');
                setFiles(previous => ({ ...previous, [kind]: chosen }));
              }} />
            </label>
            {file && <CheckoutDocumentPreview file={file} />}
          </div>;
        })}
        <label className="checkbox-label"><input type="checkbox" required /> I confirm the details and documents match this vehicle.</label>
        <button className="button" disabled={busy}>{busy ? 'Saving…' : 'Submit corrections'}</button>
      </form>}
  </main>;
}
