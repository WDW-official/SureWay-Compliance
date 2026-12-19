'use client';

import Dropdown from '@/components/dropdown';

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CalendarClock, CarFront, FileClock, FileText, FolderOpen, RefreshCw, Search } from 'lucide-react';
import AdminDateFilter from '@/components/admin-date-filter';
import { renewalBands, renewalStatus, type RenewalBand } from '@/lib/renewals';
import type { RegisterIssue, summarizeRegister } from '@/lib/corporate-register';

type CorporateData = {
  clients: { id: string; name: string }[];
  register: {
    id: string;
    name: string;
    workbookUrl: string;
    hasLocations: boolean;
    sync: { state: string; stale: boolean; lastSuccess: string | null; lastAttempt: string | null; error: string | null; refreshAfterMs: number };
    report: ReturnType<typeof summarizeRegister> | null;
  } | null;
};
const initialFilters = { band: 'all' as RenewalBand, page: 1, q: '', location: '', from: '', to: '' };
const syncDate = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
const issueLabels: Record<RegisterIssue['code'], string> = {
  'missing-identity': 'Missing or invalid vehicle ID, document ID, or document type',
  'invalid-status': 'Unrecognized version status',
  'invalid-expiry': 'Invalid expiry shown as unknown',
  duplicate: 'Duplicate record counted once',
  'conflicting-version': 'Conflicting records excluded'
};

export default function CorporateRegister({ onViewRetail }: { onViewRetail: () => void }) {
  const [data, setData] = useState<CorporateData | null>(null);
  const [client, setClient] = useState('');
  const [filters, setFilters] = useState(initialFilters);
  const [search, setSearch] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const manualRefresh = useRef(false);

  useEffect(() => {
    if (filters.from && filters.to && filters.from > filters.to) {
      manualRefresh.current = false;
      setError('The end date must be on or after the start date.');
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const method = manualRefresh.current ? 'POST' : 'GET';
    manualRefresh.current = false;
    const params = new URLSearchParams({ ...filters, page: String(filters.page), ...(client && { client }) });
    setLoading(true);
    setError('');
    void (async () => {
      try {
        const response = await fetch('/api/admin/corporate?' + params, { method, cache: 'no-store', signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'The corporate register could not be loaded.');
        if (!controller.signal.aborted) setData(result);
      } catch (error) {
        if (!controller.signal.aborted) {
          setData(null);
          setError(error instanceof Error ? error.message : 'The corporate register could not be loaded.');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [client, filters, refresh]);

  const register = data?.register;
  const report = register?.report;
  const delay = register?.sync.state === 'refreshing' ? 2000 : register?.sync.refreshAfterMs ?? 900000;
  const registerId = register?.id;
  useEffect(() => {
    if (!registerId || loading) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setRefresh(value => value + 1);
    }, delay);
    return () => window.clearInterval(timer);
  }, [registerId, delay, loading]);

  function updateFilters(changes: Partial<typeof initialFilters>) {
    setFilters(current => ({ ...current, page: 1, ...changes }));
  }

  return <section className="admin-corporate" aria-label="Corporate working register">
    <div className="admin-filters admin-filter-bar">
      {!!data?.clients.length && <label>Corporate client
        <Dropdown value={register?.id ?? client} onValueChange={choice => {
          setClient(choice);
          setData(null);
          setLoading(true);
          setFilters(initialFilters);
          setSearch('');
        }}>{data.clients.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</Dropdown>
      </label>}
      <button type="button" className="admin-control" disabled={loading} onClick={() => {
        manualRefresh.current = true;
        setRefresh(value => value + 1);
      }}><RefreshCw size={16} aria-hidden="true" /> Refresh register</button>
    </div>
    {loading && <p className="admin-source" role="status">Loading corporate register…</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {!loading && data && !register && <div className="admin-empty">
      <span className="admin-icon"><FolderOpen size={25} aria-hidden="true" /></span>
      <div><h2>No corporate register available</h2><p>Approved registers will appear here once they’re connected and you have access.</p></div>
      <button className="admin-control" type="button" onClick={onViewRetail}>View retail orders</button>
    </div>}
    {register && <>
      <div className="admin-corporate-source">
        <p className="admin-source" role="status">Google Sheets · {register.sync.lastSuccess
          ? 'Last successful sync ' + syncDate.format(new Date(register.sync.lastSuccess)) + ' WAT'
          : 'Awaiting first successful sync'}
          {register.sync.state === 'refreshing' && ' · Syncing'}
          {register.sync.stale && ' · Showing previously synced records'}
        </p>
        <a className="text-link" href={register.workbookUrl} target="_blank" rel="noreferrer">Open working spreadsheet <ArrowUpRight size={14} aria-hidden="true" /></a>
      </div>
      {register.sync.error && <p className="form-error" role="alert">{register.sync.error}
        {register.sync.lastAttempt && ' Last attempted ' + syncDate.format(new Date(register.sync.lastAttempt)) + ' WAT.'}
      </p>}
      {report && <>
        <div className="admin-metrics admin-corporate-metrics">
          <div className="admin-metric"><span className="admin-icon"><CarFront size={20} aria-hidden="true" /></span><strong>{report.counts.vehicles}</strong><span className="admin-metric-label">Vehicles with tracked documents</span></div>
          {([
            ['all', 'Current documents', 'documents', FileText],
            ['upcoming', 'Upcoming renewals', 'upcoming', CalendarClock],
            ['expired', 'Expired documents', 'expired', FileClock],
            ['unknown', 'Unknown expiry', 'unknown', FolderOpen]
          ] as const).map(([band, label, key, Icon]) => <button key={band} type="button" className="admin-metric"
            aria-pressed={filters.band === band} onClick={() => updateFilters({ band })}>
            <span className="admin-metric-top"><span className="admin-icon"><Icon size={20} aria-hidden="true" /></span><ArrowUpRight size={16} aria-hidden="true" /></span>
            <strong>{report.counts[key]}</strong><span className="admin-metric-label">{label}</span>
          </button>)}
        </div>
        <form className="admin-filters admin-filter-bar admin-order-search" onSubmit={event => {
          event.preventDefault();
          updateFilters({ q: search });
        }}>
          <label>Search register<input type="search" maxLength={100} value={search} onChange={event => setSearch(event.target.value)} placeholder="Vehicle, plate, division or document" /></label>
          <label>Expiry status<Dropdown value={filters.band} onValueChange={choice => updateFilters({ band: choice as RenewalBand })}>
            {Object.entries(renewalBands).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </Dropdown></label>
          {register.hasLocations && <label>Location<Dropdown value={filters.location} onValueChange={choice => updateFilters({ location: choice })}>
            <option value="">All locations</option>{report.locations.map(item => <option value={item} key={item}>{item}</option>)}
          </Dropdown></label>}
          <AdminDateFilter label="Expiry from" value={filters.from} max={filters.to || undefined} onChange={event => updateFilters({ from: event.target.value })} />
          <AdminDateFilter label="Expiry through" value={filters.to} min={filters.from || undefined} onChange={event => updateFilters({ to: event.target.value })} />
          <button type="submit" className="button button-small"><Search size={16} aria-hidden="true" /> Search</button>
          {(filters.band !== 'all' || filters.q || filters.from || filters.to || filters.location) && <button className="admin-control" type="button" onClick={() => {
            setSearch('');
            setFilters(initialFilters);
          }}>Clear filters</button>}
        </form>
        {report.rows.length > 0 ? <div className="admin-table" role="region" aria-label="Corporate documents" tabIndex={0}><table>
          <thead><tr><th scope="col">Vehicle</th><th scope="col">Division / location</th><th scope="col">Document</th><th scope="col">Expiry date</th><th scope="col">Status</th><th scope="col">Source</th></tr></thead>
          <tbody>{report.rows.map(row => {
            const status = renewalStatus(row.daysRemaining);
            return <tr key={row.documentId}>
              <td><strong>{row.plate || row.vehicleId}</strong>{row.vehicle && <small>{row.vehicle}</small>}{row.plate && <small>{row.vehicleId}</small>}</td>
              <td>{[row.division, row.location].filter(Boolean).join(' · ') || '—'}</td>
              <td>{row.documentType}<small>{row.documentId}</small></td>
              <td>{row.expiryDate ?? '—'}</td>
              <td><span className="admin-status" data-tone={status.tone}>{status.label}</span>{row.daysRemaining !== null && <small>
                {Math.abs(row.daysRemaining)} days {row.daysRemaining < 0 ? 'overdue' : 'remaining'}
              </small>}</td>
              <td><a className="text-link" href={register.workbookUrl + '&range=A' + row.sourceRow} target="_blank" rel="noreferrer">Row {row.sourceRow} <ArrowUpRight size={14} aria-hidden="true" /></a></td>
            </tr>;
          })}</tbody>
        </table></div> : !loading && <div className="admin-empty">
          <span className="admin-icon"><Search size={25} aria-hidden="true" /></span>
          <div><h2>No matching corporate documents</h2><p>Check the filters or open the working spreadsheet to review the source records.</p></div>
        </div>}
        {report.total > 0 && <div className="admin-pagination"><span>{report.total} documents · Page {report.page} of {Math.ceil(report.total / report.pageSize)}</span>
          <button type="button" disabled={loading || report.page <= 1} onClick={() => updateFilters({ page: report.page - 1 })}>Previous</button>
          <button type="button" disabled={loading || report.page * report.pageSize >= report.total} onClick={() => updateFilters({ page: report.page + 1 })}>Next</button>
        </div>}
        {report.issueCount > 0 && <details className="admin-panel admin-corporate-issues">
          <summary>{report.issueCount} source {report.issueCount === 1 ? 'row needs' : 'rows need'} review</summary>
          <ul>{report.issues.map(({ row, code }, index) => <li key={row + '-' + code + '-' + index}>
            <a className="text-link" href={register.workbookUrl + '&range=A' + row} target="_blank" rel="noreferrer">Row {row}</a> · {issueLabels[code]}
          </li>)}</ul>
          {report.issueCount > report.issues.length && <p className="admin-source">Open the working spreadsheet to review the full register.</p>}
        </details>}
      </>}
    </>}
  </section>;
}
