'use client';

import { ValidatedInput } from '@/components/validated-field';
import Dropdown from '@/components/dropdown';

import { useEffect, useState, type FormEvent } from 'react';
import { batchSize, fleetHeaders } from '@/lib/corporate-pilot';
import { vehicleTypes } from '@/lib/catalog';
import { CorporateBatchView, expiryLabels, portalRequest, type CorporateView } from '@/components/corporate-pilot-ui';
import styles from './corporate.module.css';

const endpoint = '/api/corporate';
type FleetStatus = keyof CorporateView['counts'];

export default function CorporatePortal() {
  const [account, setAccount] = useState<CorporateView | null>(null);
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [summary, setSummary] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState<FleetStatus | 'all'>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    portalRequest<CorporateView>(endpoint, undefined, controller.signal).then(setAccount).catch(error => {
      if (!controller.signal.aborted && error.status !== 401) setError(error.message);
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await task(); }
    catch (error) {
      if (error instanceof Error && 'status' in error && error.status === 401) setAccount(null);
      setError(error instanceof Error ? error.message : 'Try again.');
    } finally { setBusy(false); }
  }

  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const details = Object.fromEntries(new FormData(event.currentTarget));
    void run(async () => setAccount(await portalRequest(endpoint, { ...details, action: register ? 'register' : 'login' })));
  }

  function importFleet(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get('fleet');
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith('.xlsx')) {
      setError('Choose an .xlsx file.');
      return;
    }
    void run(async () => {
      setAccount(await portalRequest(endpoint + '/fleet', file));
      setNotice('Fleet imported.');
      setSelected([]);
      setSummary('');
      form.reset();
    });
  }

  const message = <>{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}</>;
  if (!account) return <main className="admin-app"><section className={`admin-login ${styles.signIn}`}>
    <h1>SureWay Corporate</h1>
    <p>{register ? 'Register your company for review by SureWay.' : 'Sign in to manage your company fleet and bulk renewals.'}</p>
    {message}
    <form className="stacked-form" onSubmit={signIn} key={String(register)}>
      {register && <><label>Company name<ValidatedInput name="name" required minLength={2} maxLength={120} autoComplete="organization" /></label>
        <label>Authorised representative<ValidatedInput name="representativeName" required minLength={2} maxLength={100} autoComplete="name" /></label></>}
      <label>Email<ValidatedInput type="email" name="email" required maxLength={200} autoComplete="username" /></label>
      <label>Password<ValidatedInput type="password" name="password" required minLength={register ? 12 : 1} maxLength={128} autoComplete={register ? 'new-password' : 'current-password'} /></label>
      <button className="button" disabled={busy}>{register ? 'Register company' : 'Sign in'}</button>
      <button className="admin-control" type="button" disabled={busy} onClick={() => { setRegister(!register); setError(''); }}>{register ? 'Back to sign in' : 'Register a company'}</button>
    </form>
  </section></main>;

  const visible = account.fleet.filter(row => (filter === 'all' || row.status === filter) &&
    (row.id.includes(query.trim().toUpperCase()) || row.plate.includes(query.trim().toUpperCase())));
  const action = (data: object) => void run(async () => {
    setAccount(await portalRequest(endpoint, data));
    setSelected([]);
  });
  return <main className="admin-app"><div className={`admin-main ${styles.dashboard}`}>
    <header className={`admin-title ${styles.header}`}>
      <h1>{account.name}</h1>
      <div className={styles.actions}><button className="admin-control" disabled={busy} onClick={() => void run(async () => {
        setAccount(await portalRequest(endpoint));
        setSelected([]);
      })}>Refresh</button>
      <button className="admin-control" disabled={busy} onClick={() => void run(async () => {
        await portalRequest(endpoint, { action: 'logout' });
        setAccount(null); setSelected([]); setSummary(''); setQuery(''); setFilter('all');
      })}>Sign out</button></div>
    </header>
    {message}
    {account.state === 'pending' ? <section className="admin-panel"><h2>Awaiting account approval</h2><p>SureWay will verify your company representative before fleet imports and renewals become available.</p></section> :
      <>
        <section className="admin-panel">
          <h2>Fleet overview</h2>
          <p>{account.fleet.length} vehicles · {account.counts.upcoming} due within 30 days · {account.counts.expired} expired · {account.counts.unknown} missing expiry dates</p>
          <p>{account.counts.current} current · {account.batches.reduce((total, batch) => total + batch.items.filter(item => item.status === 'processing').length, 0)} in processing</p>
          {account.aiSummaryAvailable && <button className="admin-control" disabled={busy} onClick={() => void run(async () => {
            setSummary('');
            const response = await portalRequest<{ summary: string }>(endpoint, { action: 'report' });
            setSummary(response.summary);
          })}>Generate AI summary</button>}
          {summary && <p role="status">{summary}</p>}
        </section>
        <section className="admin-panel">
          <h2>Import fleet from Excel</h2>
          <p>Use these four headers on the first sheet in this order. {fleetHeaders.join(' · ')}</p>
          <p>Use {vehicleTypes.filter(type => type !== 'Other / not sure').join(', ')} for vehicle type. Use an Excel date or YYYY-MM-DD for the expiry, or leave it blank if unknown.</p>
          <form className="stacked-form" onSubmit={importFleet}>
            <label>Excel workbook<ValidatedInput type="file" name="fleet" accept=".xlsx" required /></label>
            <button className="admin-control" disabled={busy}>Import workbook</button>
          </form>
        </section>
        <section className="admin-panel">
          <h2>Vehicles and expiries</h2>
          <div className="stacked-form">
            <label>Search by vehicle ID or plate<input value={query} onChange={event => setQuery(event.target.value)} /></label>
            <label>Expiry status<Dropdown value={filter} onValueChange={choice => setFilter(choice as FleetStatus | 'all')}>
              <option value="all">All</option>{Object.entries(expiryLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </Dropdown></label>
          </div>
          {visible.length ? <div className="admin-table" tabIndex={0}><table aria-label="Fleet vehicles">
            <thead><tr><th>Quote</th><th>Vehicle</th><th>Plate</th><th>Licence expiry</th><th>Status</th></tr></thead>
            <tbody>{visible.map(row => <tr key={row.id}>
              <td>{row.reserved ? 'In quotation' : ['upcoming', 'expired'].includes(row.status) && <input
                aria-label={'Select ' + row.id} type="checkbox" checked={selected.includes(row.id)}
                disabled={busy || selected.length >= batchSize && !selected.includes(row.id)}
                onChange={event => setSelected(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />}</td>
              <td>{row.id}<small>{row.vehicleType}</small></td><td>{row.plate}</td><td>{row.expiry ?? 'Unknown'}</td><td>{expiryLabels[row.status]}</td>
            </tr>)}</tbody></table></div> : <p>{account.fleet.length ? 'No matching vehicles.' : 'Import your fleet to get started.'}</p>}
          <button className="admin-control" disabled={busy || !selected.length} onClick={() => action({ action: 'quote', ids: selected })}>Create renewal quotation{selected.length ? ' (' + selected.length + ')' : ''}</button>
        </section>
        <section className="admin-panel">
          <h2>Quotations and processing</h2>
          {!account.batches.length && <p>No quotations yet.</p>}
          {[...account.batches].reverse().map(batch => <CorporateBatchView key={batch.id} batch={batch} actions={<div>
            {batch.state === 'draft' && <button className="admin-control" disabled={busy} onClick={() => action({ action: 'submit', id: batch.id })}>Submit for authorization</button>}
            {['draft', 'submitted'].includes(batch.state) && <button className="admin-control" disabled={busy} onClick={() => action({ action: 'withdraw', id: batch.id })}>Withdraw quote</button>}
          </div>} />)}
        </section>
      </>}
  </div></main>;
}
