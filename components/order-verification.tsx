'use client';

import { useState } from 'react';
import { checkLabels, vendorServices, type Report, type Verification } from '@/lib/verification';
import Dropdown from './dropdown';
import { ValidatedTextarea } from './validated-field';
import { useVendors } from './vendor-management';

const findingLabels = { match: 'Match', mismatch: 'Mismatch', unreadable: 'Unreadable', manual: 'Check manually', not_applicable: 'Not applicable' };
export default function OrderVerification({ report, revision, verification, canApprove, busy, submit }: {
  report: Report; revision: number; verification?: Verification; canApprove: boolean; busy: boolean;
  submit: (data: Record<string, unknown>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const approved = verification?.state === 'approved';
  const blocked = report.outcome === 'Correction required' || report.outcome === 'Unreadable document';
  const showForm = canApprove && !blocked && (!approved || editing);
  const { vendors, error } = useVendors(showForm);
  const [choices, setChoices] = useState<Record<string,string>>({});
  const target = { fingerprint: report.fingerprint, revision };
  return <section className="admin-file order-verification">
    <h3>Order verification</h3>
    <p><strong>{report.outcome}</strong> · {report.reviewedFiles ? 'Master Agent document review' : 'Staff document check required'}</p>
    {report.summary && <p>{report.summary}</p>}
    {!!report.missing.length && <p className="form-error">Missing {report.missing.join(', ')}</p>}
    {report.checks.map(key => <div key={key} className="verification-result">
      <span>{checkLabels[key]}</span><strong data-flag={report.results[key]}>{findingLabels[report.results[key] ?? 'manual']}</strong>
    </div>)}
    {blocked && <p>Request a correction before approving this order.</p>}
    {verification && <div className="verification-record">
      <strong>{approved ? 'Vendor assignments approved' : 'Order on hold'}</strong>
      <p>{verification.staffName} · {new Date(verification.at).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' })} WAT</p>
      <p>{verification.note}</p>
      {verification.assignments.map(item => <p key={item.service}>{vendorServices.find(s => s.id === item.service)?.name} · {item.vendorName}</p>)}

      {approved && canApprove && <button type="button" className="admin-control" onClick={() => setEditing(!editing)}>{editing ? 'Cancel changes' : 'Reassign and review'}</button>}
    </div>}
    {showForm && <form className="stacked-form" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const assignments = report.services.map(service => {
        const vendorId = choices[service];
        return { service, vendorId, revision: vendors?.find(v => v.id === vendorId)?.revision };
      });
      submit({ ...target, action: 'approve', assignments, note: form.get('note'), checked: form.getAll('checked'), confirmed: form.has('confirmed') });
    }}>
      <h3>First approval · Order and vendors</h3>
      {error && <p role="alert">{error}</p>}
      {report.services.map(service => {
        const available = vendors?.filter(v => v.active && v.services.includes(service)) ?? [];
        const chosen = available.find(v => v.id === choices[service]);
        return <label key={service}>{vendorServices.find(item => item.id === service)?.name}
          <Dropdown required value={choices[service] ?? ''} onValueChange={value => setChoices(previous => ({ ...previous, [service]: value }))}>
            <option value="" disabled>{!vendors ? 'Loading vendors…' : available.length ? 'Select vendor' : 'Register an active vendor for this service'}</option>
            {available.map(v => <option key={v.id} value={v.id}>{v.name} · {v.turnaroundDays} working days</option>)}
          </Dropdown>
          {chosen && <small>{chosen.contact} · {chosen.whatsapp} · {chosen.email}</small>}
        </label>;
      })}
      <fieldset className="verification-checks"><legend>Confirm your review</legend>
        {report.checks.map(key => <label key={key}><input required type="checkbox" name="checked" value={key} />{checkLabels[key]}</label>)}
        <label><input type="checkbox" required name="confirmed" />I verified payment, the application and each vendor assignment.</label>
      </fieldset>
      <label>{report.outcome === 'Verified' ? 'Approval note (optional)' : 'Manual verification notes'}
        <ValidatedTextarea name="note" required={report.outcome !== 'Verified'} minLength={report.outcome !== 'Verified' ? 5 : 0} maxLength={500} />
      </label>
      <p>When automatic dispatch is enabled, approval queues a WhatsApp request for each assigned service.</p>
      <button className="button button-small" disabled={busy || !vendors || report.services.some(id => !choices[id])}>Approve order and vendors</button>
    </form>}
    <details><summary>{verification?.state === 'held' ? 'Update hold reason' : 'Place order on hold'}</summary>
      <form className="stacked-form" onSubmit={event => {
        event.preventDefault();
        submit({ ...target, action: 'hold', note: new FormData(event.currentTarget).get('note') });
      }}>
        <label>Reason for hold<ValidatedTextarea required name="note" minLength={5} maxLength={500} /></label>
        <button className="admin-control" disabled={busy}>Save hold and clear approval</button>
      </form>
    </details>
  </section>;
}
