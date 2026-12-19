'use client';

import { ValidatedInput } from '@/components/validated-field';
import Dropdown from '@/components/dropdown';

import { useEffect, useState, type FormEvent } from 'react';
import { CorporateBatchView, portalRequest, type CorporateView } from './corporate-pilot-ui';
import { money } from '@/lib/catalog';

const endpoint = '/api/admin/corporate-accounts';
type CompanyList = { companies: Pick<CorporateView, 'id' | 'name' | 'state'>[]; hasMore: boolean };

export default function CorporateAccountsAdmin() {
  const [list, setList] = useState<CompanyList>({ companies: [], hasMore: false });
  const [company, setCompany] = useState<CorporateView | null>(null);
  const [id, setId] = useState('');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    Promise.all([
      portalRequest<CompanyList>(endpoint + '?page=' + page, undefined, controller.signal),
      id ? portalRequest<CorporateView>(endpoint + '?company=' + id, undefined, controller.signal) : Promise.resolve(null)
    ]).then(([list, company]) => {
      setList(list);
      setCompany(company);
    }).catch(error => {
      if (!controller.signal.aborted) { setError(error.message); setCompany(null); }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [page, id, refresh]);

  function changePage(next: number) {
    setPage(next);
    setId('');
    setCompany(null);
  }

  async function act(action: object) {
    if (!company) return;
    setBusy(true);
    setError('');
    try {
      const updated = await portalRequest<CorporateView>(endpoint, { ...action, companyId: company.id, revision: company.revision });
      setCompany(updated);
      setList(current => ({ ...current, companies: current.companies.map(item => item.id === updated.id ? { ...item, state: updated.state } : item) }));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Try again.');
    } finally { setBusy(false); }
  }

  function approveCompany(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = String(data.get('rate'));
    if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
      setError('Enter a naira amount with up to two decimal places.');
      return;
    }
    const [naira, kobo = ''] = value.split('.');
    void act({
      action: 'approve-company', rateKobo: Number(naira) * 100 + Number(kobo.padEnd(2, '0')),
      representativeVerified: data.get('verified') === 'on'
    });
  }

  return <section className="admin-panel">
    <h2>Corporate accounts and fleet work</h2>
    <p>Review company registrations, authorize submitted quotations and track the work by vehicle.</p>
    <div className="stacked-form"><label>Company<Dropdown disabled={loading || busy} value={id} onValueChange={choice => { setCompany(null); setId(choice); }}>
      <option value="">{list.companies.length ? 'Choose a company' : 'No corporate accounts'}</option>
      {list.companies.map(item => <option key={item.id} value={item.id}>{item.name} · {item.state}</option>)}
    </Dropdown></label></div>
    <button className="admin-control" disabled={loading || busy} onClick={() => setRefresh(value => value + 1)}>Refresh accounts</button>{' '}
    {page > 1 && <button className="admin-control" disabled={loading || busy} onClick={() => changePage(page - 1)}>Previous page</button>}{' '}
    {list.hasMore && <button className="admin-control" disabled={loading || busy} onClick={() => changePage(page + 1)}>Next page</button>}
    {loading && <p role="status">Loading company accounts…</p>}
    {error && <p role="alert">{error}</p>}
    {company && company.id === id && <div key={company.id}>
      <h3>{company.name}</h3>
      <p>{company.representativeName} · {company.email}</p>
      {company.state === 'pending' ? <form className="stacked-form" onSubmit={approveCompany}>
        <label>Approved licence renewal price per vehicle (₦)<ValidatedInput name="rate" type="number" min="0.01" max="1000000" step="0.01" required /></label>
        <label><input type="checkbox" name="verified" required /> I verified the company and its authorised representative.</label>
        <button className="admin-control" disabled={busy || loading}>Approve company</button>
      </form> : <>
        <p>{company.fleet.length} vehicles · {company.counts.upcoming} due within 30 days · {company.counts.expired} expired · {company.counts.unknown} missing expiry dates</p>
        {company.rateKobo !== undefined && <p>Approved renewal price {money(company.rateKobo / 100, true)} per vehicle</p>}
        {!company.batches.filter(batch => batch.state !== 'draft').length && <p>No quotations have been submitted.</p>}
        {[...company.batches].reverse().filter(batch => batch.state !== 'draft').map(batch => <CorporateBatchView key={batch.id} batch={batch}
          actions={batch.state === 'submitted' && <form className="stacked-form" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void act({ action: 'authorize-quote', id: batch.id, creditRef: data.get('reference'), creditVerified: data.get('verified') === 'on' });
          }}>
            <label>Approved corporate credit reference<ValidatedInput name="reference" required minLength={3} maxLength={80} /></label>
            <label><input type="checkbox" name="verified" required /> I confirmed approved credit covers this quotation.</label>
            <button className="admin-control" disabled={busy || loading}>Authorize quotation</button>
          </form>}
          vehicleAction={batch.state === 'authorized' ? vehicle => vehicle.status === 'queued' && <button className="admin-control"
            disabled={busy || loading} onClick={() => void act({ action: 'start-item', id: batch.id, vehicleId: vehicle.id })}>Start processing</button> : undefined} />)}
      </>}
    </div>}
  </section>;
}
