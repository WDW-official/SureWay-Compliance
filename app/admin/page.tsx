'use client';

import { ValidatedInput, ValidatedTextarea } from '@/components/validated-field';
import Dropdown from '@/components/dropdown';

import BrandLogo from '@/components/brand-logo';
import AdminDateFilter from '@/components/admin-date-filter';
import AdminAgent from '@/components/admin-agent';
import AdminDocumentPreview, { type PreviewDocument } from '@/components/admin-document-preview';
import AdminSkeleton from '@/components/admin-skeleton';
import CorporateRegister from '@/components/corporate-register';
import CorporateAccountsAdmin from '@/components/corporate-accounts-admin';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  ArrowRight, ArrowUpRight, Ban, Bell, Bot, CalendarClock, CheckCircle2, ChevronDown, ClipboardCheck,
  Building2, Eye, EyeOff, FileClock, FileText, FolderOpen, LayoutDashboard, LogOut, Menu, MessageSquareText, PackageCheck, Receipt,
  RefreshCw, Search, ShieldAlert, ShieldCheck, UsersRound, Wallet, type LucideIcon
} from 'lucide-react';
import { money, services, statusLabels, statuses, uploadKindLabels, type UploadKind, type UploadServiceId, type VehicleUse } from '@/lib/catalog';
import { refundLabels, refundPausesFulfillment } from '@/lib/refunds';
import { orderViews, type OrderView } from '@/lib/admin-orders';
import { renewalBands, renewalStatus, type RenewalBand, type RenewalState } from '@/lib/renewals';
import { staffPasswordMaxLength, staffPasswordMinLength, staffRoleLabels, staffRoles, type StaffRole, type StaffSession } from '@/lib/staff-permissions';

type Archive = { driveFolderId?: string; submissionState?: string; submissionAttempts?: number; submissionError?: string };
type Row = {
  _id: string; reference: string; name: string; email: string; phone: string; plate: string; make: string;
  vehicleType?: string; status: string; total: number; services: string[]; delivery: string;
  paymentVerified: boolean; documentsCreated: boolean;
};
type StaffDocument = {
  id: string; name: string; review?: { id: string; state: 'approved' | 'rejected'; note: string };
  release?: { email: string };
  renewal?: { documentType: string; state: RenewalState; expiryDate: string | null };
};
type Order = Row & Archive & {
  vehicleUse?: VehicleUse;
  address: string; paidAt?: string; paystackTransactionId?: string; documentsCreatedAt?: string;
  insurance?: { kind: string }; documents: StaffDocument[];
  uploads: { id: string; name: string; documentType?: UploadKind; serviceId?: UploadServiceId }[];
  refund?: { status: string; reference: string; amountKobo: number };
  aiReview?: {
    state: 'queued' | 'running' | 'awaiting_review' | 'followup_queued' | 'reviewed' | 'failed' | 'stale';
    runId: string; attempts: number; lockUntil?: string;
    assessment?: { findings: 'metadata_complete' | 'needs_staff_check'; nextStep: 'review_for_assignment' | 'check_supporting_documents'; summary: string };
    acknowledgement?: string; history: { action: string; at: string }[];
  };
};
type Lead = Archive & { _id: string; name: string; company?: string; email: string; phone: string; kind: string; status: string; message: string; documents: string[] };
type Job = { key: string; subject: string; lastError?: string; attempts: number };
type Account = { _id: string; name: string; email: string; role: StaffRole; active: boolean };
type Dashboard = { counts: Record<OrderView, number> | null; orders: Row[]; total: number; page: number; pageSize: number; refreshedAt: string; source: string | null };
type RenewalReport = {
  counts: { upcoming: number; expired: number; unknown: number };
  rows: { reference: string; make?: string; plate?: string; documentName: string; documentType?: string;
    expiryDate: string | null; daysRemaining: number | null }[];
  page: number; pageSize: number; total: number; refreshedAt: string;
};
type Tab = 'overview' | 'orders' | 'corporate' | 'renewals' | 'enquiries' | 'notifications' | 'agent' | 'staff';
type Filters = { segment: 'b2c' | 'b2b'; from: string; to: string; view: OrderView; q: string; page: number };

const metricStyles: Record<OrderView, { icon: LucideIcon; tone?: string }> = {
  all: { icon: Receipt },
  awaitingPayment: { icon: Wallet, tone: 'warning' },
  paid: { icon: CheckCircle2, tone: 'success' },
  processing: { icon: PackageCheck },
  completed: { icon: ClipboardCheck, tone: 'success' },
  cancelled: { icon: Ban, tone: 'danger' },
  qaExceptions: { icon: ShieldAlert, tone: 'danger' }
};
const renewalMetrics = [
  { band: 'upcoming', label: 'Upcoming renewals', icon: CalendarClock, tone: 'warning' },
  { band: 'expired', label: 'Expired documents', icon: FileClock, tone: 'danger' }
] as const;

const assessmentStatus = {
  queued: 'Waiting for assessment', running: 'Agent running', awaiting_review: 'Awaiting staff review',
  followup_queued: 'Waiting for agent acknowledgement', reviewed: 'Staff review recorded',
  failed: 'Agent run failed', stale: 'Order changed during review'
};
const assessmentEvents: Record<string, string> = {
  order_received: 'Test order received', payment_verified: 'Test payment verified', assessment_queued: 'Assessment queued',
  agent_started: 'Master Operations Agent started', assessment_ready: 'Assessment ready for staff review',
  test_email_queued: 'Test email queued', staff_accept: 'Staff accepted the recommendation', staff_dismiss: 'Staff dismissed the recommendation',
  agent_acknowledged_decision: 'Agent acknowledged the staff decision', agent_failed: 'Agent run failed',
  order_changed: 'Order changed before review completed', retry_requested: 'Staff requested a retry'
};

function documentTypeName(id?: string) {
  return id === 'insurance' ? 'Motor vehicle insurance' : services.find(service => service.id === id)?.name ?? 'Unclassified';
}

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch('/api/admin' + path, { cache: 'no-store', ...options });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Could not complete the request.');
  return payload;
}

function json(method: string, value: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

function orderStatus(status: string, paymentVerified: boolean) {
  return status === 'paid' && !paymentVerified ? 'Awaiting payment verification' : statusLabels[status] ?? status;
}

function orderStatusTone(status: string, paymentVerified: boolean) {
  if (status === 'cancelled') return 'danger';
  if (status === 'completed' || status === 'paid' && paymentVerified) return 'success';
  return status === 'paid' || status === 'payment_pending' ? 'warning' : 'neutral';
}

function ArchiveStatus({ record }: { record: Archive }) {
  if (!record.submissionState) return null;
  return <p className="admin-source">{record.driveFolderId
    ? <a className="text-link" href={'https://drive.google.com/drive/folders/' + encodeURIComponent(record.driveFolderId)} target="_blank" rel="noreferrer">Open private Drive archive <ArrowUpRight size={14} /></a>
    : 'Drive archive: ' + ((record.submissionAttempts ?? 0) >= 10 ? 'needs attention' : record.submissionState)}
    {record.submissionError && <small> · {record.submissionError}</small>}</p>;
}

function PasswordField({ label, autoComplete }: {
  label: string;
  autoComplete: 'current-password' | 'new-password';
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const newPassword = autoComplete === 'new-password';
  useEffect(() => {
    const form = input.current?.form;
    const button = toggle.current;
    let start: Touch | undefined;
    const conceal = () => setVisible(false);
    const startTap = (event: TouchEvent) => {
      start = event.touches.length === 1 ? event.changedTouches[0] : undefined;
    };
    const finishTap = (event: TouchEvent) => {
      const touch = event.changedTouches[0];
      const origin = start;
      start = undefined;
      if (!event.cancelable || !origin || !touch || touch.identifier !== origin.identifier ||
          Math.hypot(touch.clientX - origin.clientX, touch.clientY - origin.clientY) > 10 ||
          !button?.contains(document.elementFromPoint(touch.clientX, touch.clientY))) return;
      // Handle the tap here and suppress the follow-up click and focus change.
      event.preventDefault();
      setVisible(value => !value);
    };
    form?.addEventListener('reset', conceal);
    button?.addEventListener('touchstart', startTap, { passive: true });
    button?.addEventListener('touchend', finishTap, { passive: false });
    return () => {
      form?.removeEventListener('reset', conceal);
      button?.removeEventListener('touchstart', startTap);
      button?.removeEventListener('touchend', finishTap);
    };
  }, []);
  return <div className="admin-password">
    <label htmlFor={id}>{label}</label>
    <div className="admin-password-input">
      <ValidatedInput ref={input} id={id} name="password" type={visible ? 'text' : 'password'} autoComplete={autoComplete}
        minLength={newPassword ? staffPasswordMinLength : undefined} maxLength={staffPasswordMaxLength}
        aria-describedby={newPassword ? id + '-hint' : undefined} spellCheck={false} autoCapitalize="none" required />
      <button ref={toggle} className="admin-control" type="button" aria-controls={id} aria-label={visible ? 'Hide password' : 'Show password'}
        onPointerDown={event => {
          if (event.pointerType === 'mouse' && document.activeElement === input.current) event.preventDefault();
        }}
        onClick={() => setVisible(value => !value)}>
        {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      </button>
    </div>
    {newPassword && <small id={id + '-hint'}>At least {staffPasswordMinLength} characters.</small>}
  </div>;
}

function EmptyState({ icon: Icon, title, description, action, compact = false }: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
  compact?: boolean;
}) {
  return <div className={compact ? 'admin-empty admin-empty-compact' : 'admin-empty'}>
    <span className="admin-icon"><Icon size={compact ? 17 : 25} aria-hidden="true" /></span>
    <div className="admin-empty-copy">
      {compact ? <strong>{title}</strong> : <h2>{title}</h2>}
      {description && <p>{description}</p>}
    </div>
    {action && <button type="button" className="admin-control" onClick={action.onClick}>{action.label}</button>}
  </div>;
}

function OrderDialog({ order, session, onClose, onChange }: { order: Order; session: StaffSession; onClose: () => void; onChange: (order: Order) => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const can = (permission: StaffSession['permissions'][number]) => session.permissions.includes(permission);
  const paid = Boolean(order.paidAt && order.paystackTransactionId);
  const held = order.status === 'cancelled' || refundPausesFulfillment(order.refund, order.total);
  const documentTypes = [...(order.services ?? []), ...(order.insurance ? ['insurance'] : [])];
  const aiReview = can('agent:sandbox') && order.aiReview;
  const previewFiles: PreviewDocument[] = [
    ...order.uploads.map(({ id, name }) => ({ id, name, kind: 'upload' as const })),
    ...order.documents.map(({ id, name }) => ({ id, name, kind: 'output' as const }))
  ];
  async function update(path: string, options: RequestInit) {
    setBusy(true);
    setError('');
    try {
      await api(path, options);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save.');
    } finally {
      try { await onChange(order); } catch { setError('Could not refresh this order.'); }
      setBusy(false);
    }
  }
  const action = (path: string, fields: Record<string, unknown>) => update('/orders/' + path, json('POST', { reference: order.reference, ...fields }));

  return <dialog ref={dialog} className="modal admin-order-dialog" aria-labelledby="order-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="modal-top"><h2 id="order-title">{order.reference}</h2><button type="button" disabled={busy} onClick={onClose} aria-label="Close order">×</button></div>
    <div className="admin-order-summary">
      <div>
        <p>{order.name} · {order.email} · {order.phone}</p>
        <p>{order.make} · {order.plate}{order.vehicleUse && ` · ${order.vehicleUse}`}</p>
        <p>{order.delivery === 'delivery' ? order.address : order.insurance && !order.services?.length ? 'Digital insurance' : 'Collection'}</p>
      </div>
      <div className="admin-order-payment">
        <span className="admin-status" data-tone={orderStatusTone(order.status, paid)}>{orderStatus(order.status, paid)}</span>
        <span>{paid ? 'Verified payment' : 'Payment unverified'}</span>
        <strong>{money(order.total, true)}</strong>
      </div>
    </div>
    <ArchiveStatus record={order} />
    {error && <p className="form-error" role="alert">{error}</p>}
    {aiReview && <section className="admin-file">
      <h3>AI assessment</h3>
      <p>{assessmentStatus[aiReview.state]}</p>
      {aiReview.assessment && <>
        <p>{aiReview.assessment.summary}</p>
        <p className="admin-source">{aiReview.assessment.findings === 'metadata_complete' ? 'Required metadata available' : 'Metadata needs staff review'} · {
          aiReview.assessment.nextStep === 'review_for_assignment' ? 'Review for assignment' : 'Check supporting documents'
        }</p>
      </>}
      {aiReview.acknowledgement && <p>{aiReview.acknowledgement}</p>}
      <div className="admin-filters">
        <button type="button" className="admin-control" disabled={busy} onClick={() => void onChange(order).catch(() => setError('Could not refresh this order.'))}>Refresh assessment</button>
        {aiReview.state === 'awaiting_review' && !held && <>
          <button type="button" className="admin-control" disabled={busy} onClick={() => void action('agent-review', { runId: aiReview.runId, decision: 'accept' })}>Accept recommendation</button>
          <button type="button" className="admin-control" disabled={busy} onClick={() => void action('agent-review', { runId: aiReview.runId, decision: 'dismiss' })}>Dismiss recommendation</button>
        </>}
        {!held && aiReview.attempts < 4 && (['queued', 'followup_queued', 'failed', 'stale'].includes(aiReview.state) ||
          aiReview.state === 'running' && !!aiReview.lockUntil && Date.parse(aiReview.lockUntil) <= Date.now()) &&
          <button type="button" className="admin-control" disabled={busy} onClick={() => void action('agent-review', { runId: aiReview.runId, decision: 'retry' })}>Run pending assessment</button>}
      </div>
      <details><summary>AI activity log</summary><ol>
        {aiReview.history.map((entry, index) => <li key={index}>{new Intl.DateTimeFormat('en-NG', {
          timeStyle: 'short', dateStyle: 'short', timeZone: 'Africa/Lagos'
        }).format(new Date(entry.at))} · {assessmentEvents[entry.action] ?? entry.action}</li>)}
      </ol></details>
    </section>}
    <h3>Supporting uploads</h3>
    {order.uploads.length
      ? <ul className="admin-documents">{order.uploads.map((file, index) => <li key={file.id} className="admin-document-row">
        <FileText size={19} aria-hidden="true" />
        <div><button type="button" className="admin-document-link" onClick={() => setPreviewIndex(index)}>{file.name}</button>
          {file.documentType && <small>{uploadKindLabels[file.documentType]}{file.serviceId && ` · ${documentTypeName(file.serviceId)}`}</small>}
        </div>
        <button type="button" className="admin-control admin-preview-button" aria-label={`Preview ${file.name}`} onClick={() => setPreviewIndex(index)}><Eye size={16} aria-hidden="true" />Preview</button>
      </li>)}</ul>
      : <EmptyState compact icon={FolderOpen} title="No files attached" />}
    <h3>Output documents</h3>
    {order.documents.map((file, index) => <section key={file.id} className="admin-file">
      <div className="admin-document-row admin-document-output">
        <FileText size={19} aria-hidden="true" />
        <div><button type="button" className="admin-document-link" onClick={() => setPreviewIndex(order.uploads.length + index)}>{file.name}</button></div>
        <button type="button" className="admin-control admin-preview-button" aria-label={`Preview ${file.name}`} onClick={() => setPreviewIndex(order.uploads.length + index)}><Eye size={16} aria-hidden="true" />Preview</button>
      </div>
      <p>{file.release ? 'Released to verified recipient' : file.review?.state === 'approved' ? 'Approved · awaiting release' : file.review?.state === 'rejected' ? 'Rejected · correction needed' : 'Awaiting QA'}</p>
      {file.release && <p className="admin-source">{file.renewal?.state === 'superseded' ? 'Superseded version' :
        file.renewal?.state === 'no-expiry' ? 'No expiry applies' : file.renewal?.expiryDate ? 'Verified expiry · ' + file.renewal.expiryDate : 'Expiry unverified'}</p>}
      {file.review?.note && <p className="admin-source">{file.review.note}</p>}
      {!held && paid && !file.release && can('documents:review') && <form className="stacked-form" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void action('documents', { documentId: file.id, action: data.get('decision'), note: data.get('note') });
      }}><label>Review decision<Dropdown name="decision"><option value="approve">Approve version</option><option value="reject">Request correction</option></Dropdown></label>
        <label>Review note<ValidatedInput name="note" required minLength={3} maxLength={500} /></label>
        <button className="button button-small" disabled={busy}>Save review</button>
      </form>}
      {!held && paid && !file.release && file.review?.state === 'approved' && can('documents:release') && <form className="stacked-form" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void action('documents', { documentId: file.id, action: 'release', reviewId: file.review?.id, email: data.get('email'), recipientConfirmed: data.get('confirm') === 'on' });
      }}><label>Verified email<ValidatedInput name="email" type="email" required /></label>
        <label className="checkbox-label"><input name="confirm" type="checkbox" required /> I verified this recipient for the order.</label>
        <button className="button button-small" disabled={busy}>Release this version and email recipient</button>
      </form>}
      {!held && paid && file.release && file.review?.state === 'approved' && can('documents:review') && documentTypes.length > 0 &&
        <details className="admin-renewal-details"><summary>Record renewal details</summary>
          <form className="stacked-form" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void action('documents', { documentId: file.id, action: 'record-renewal', documentType: data.get('documentType'),
              state: data.get('state'), expiryDate: data.get('expiryDate') || null, detailsConfirmed: data.get('confirm') === 'on' });
          }}>
            <label>Document type<Dropdown required name="documentType" defaultValue={file.renewal?.documentType ?? ''}>
              <option value="" disabled>Choose a type</option>
              {documentTypes.map(id => <option value={id} key={id}>{documentTypeName(id)}</option>)}
            </Dropdown></label>
            <label>Version status<Dropdown name="state" defaultValue={file.renewal?.state ?? 'current'}>
              <option value="current">Current version</option><option value="superseded">Superseded by a replacement</option><option value="no-expiry">No expiry applies</option>
            </Dropdown></label>
            <label>Verified expiry date<input name="expiryDate" type="date" defaultValue={file.renewal?.expiryDate ?? ''} /></label>
            <p className="admin-source">Leave the date blank if expiry is unknown or does not apply.</p>
            <label className="checkbox-label"><input name="confirm" type="checkbox" required /> I checked these details against the issued document.</label>
            <button className="button button-small" disabled={busy}>Save renewal details</button>
          </form>
        </details>}
    </section>)}
    {!order.documents.length && <EmptyState compact icon={FileText} title="No output documents yet" />}
    {can('orders:write') && !held && paid && order.status !== 'completed' && <section className="admin-file">
      <h3>Fulfilment</h3>
      {!order.documentsCreatedAt && !order.documents.length && <button className="text-link" type="button" disabled={busy} onClick={() => action('documents-created', {})}>Mark documents created</button>}
      <form className="stacked-form" onSubmit={event => { event.preventDefault(); void update('/orders', { method: 'PATCH', body: new FormData(event.currentTarget) }); }}>
        <input type="hidden" name="reference" value={order.reference} />
        <label>Order status<Dropdown name="status" key={order.status} defaultValue={order.status === 'paid' ? 'processing' : order.status}>
          {statuses.filter(status => !['paid', 'payment_pending'].includes(status) && (status !== 'out_for_delivery' || order.delivery === 'delivery') &&
            (status !== 'ready_for_collection' || order.delivery === 'collection' && !(order.insurance && !order.services?.length))).map(status => <option key={status} value={status}>{statusLabels[status]}</option>)}
        </Dropdown></label>
        <label>Attach a version for QA<input name="file" type="file" accept=".pdf,.jpg,.jpeg,.png" /></label>
        <button className="button button-small" disabled={busy}>Save fulfilment update</button>
      </form>
    </section>}
    {can('refunds') && paid && <section className="admin-file"><h3>Exceptional refund</h3>
      {order.refund ? <><p>{refundLabels[order.refund.status]} · {money(order.refund.amountKobo / 100, true)}</p>
        {order.refund.status !== 'processed' && <button className="text-link" type="button" disabled={busy} onClick={() => action('refund', { action: 'refresh' })}>Check status with Paystack</button>}</>
        : <form className="stacked-form" onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          if (window.confirm('Submit this exceptional refund to Paystack?')) {
            void action('refund', { action: 'refund', reason: data.get('reason'), amountKobo: Math.round(Number(data.get('amount')) * 100) });
          }
        }}><label>Refund amount (₦)<ValidatedInput name="amount" type="number" min="0.01" max={order.total} step="0.01" defaultValue={order.total} required /></label>
          <label>Reason<ValidatedTextarea name="reason" required minLength={10} maxLength={250} /></label>
          <button className="button button-small" disabled={busy}>Submit refund to Paystack</button>
        </form>}
    </section>}
    {previewIndex !== null && previewFiles[previewIndex] && <AdminDocumentPreview reference={order.reference} files={previewFiles} initialFile={previewIndex}
      canDownload={can('documents:download')} onClose={() => setPreviewIndex(null)} />}
  </dialog>;
}

export default function Admin() {
  const [session, setSession] = useState<StaffSession | null>();
  const [sessionError, setSessionError] = useState('');
  const sessionRequest = useRef<AbortController | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [navigation, showNavigation] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const [filters, setFilters] = useState<Filters>({ segment: 'b2c', from: '', to: '', view: 'all', q: '', page: 1 });
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [renewals, setRenewals] = useState<RenewalReport | null>(null);
  const [renewalBand, setRenewalBand] = useState<RenewalBand>('upcoming');
  const [renewalPage, setRenewalPage] = useState(1);
  const [renewalsLoading, setRenewalsLoading] = useState(false);
  const [renewalsError, setRenewalsError] = useState('');
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [active, setActive] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failedLoad, setFailedLoad] = useState<Tab | null>(null);
  const [error, setError] = useState('');

  const loadSession = useCallback(async () => {
    sessionRequest.current?.abort();
    setSessionError('');
    const controller = new AbortController();
    sessionRequest.current = controller;
    const { signal } = controller;
    try {
      const response = await fetch('/api/admin/session', { cache: 'no-store', signal });
      if (signal.aborted) return;
      if (response.status === 401) {
        setSession(null);
        return;
      }
      if (!response.ok) throw new Error('Could not load your staff session.');
      const operator: StaffSession = await response.json();
      if (signal.aborted) return;
      setSession(operator);
    } catch {
      if (!signal.aborted) setSessionError('Could not check your staff session. Try again.');
    }
  }, []);
  useEffect(() => {
    void loadSession();
    return () => sessionRequest.current?.abort();
  }, [loadSession]);

  useEffect(() => {
    if (!navigation) return;
    const desktop = window.matchMedia('(width > 760px)');
    function onResize(event: MediaQueryListEvent) {
      if (event.matches) showNavigation(false);
    }
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !sidebarRef.current?.contains(event.target)) showNavigation(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      showNavigation(false);
      navigationToggle.current?.focus({ preventScroll: true });
    }
    desktop.addEventListener('change', onResize);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      desktop.removeEventListener('change', onResize);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [navigation]);

  useEffect(() => {
    const retail = (tab === 'overview' || tab === 'orders') && filters.segment === 'b2c' && session?.permissions.includes('orders:read');
    if (!session || !retail && tab !== 'enquiries' && tab !== 'notifications' && tab !== 'staff') {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    async function refresh() {
      setLoading(true);
      setFailedLoad(null);
      setError('');
      try {
        const options = { signal: controller.signal };
        if (retail) {
          const query = new URLSearchParams({ ...filters, page: String(filters.page) });
          const data = await api<Dashboard>('/dashboard?' + query.toString(), options);
          if (!controller.signal.aborted) setDashboard(data);
        } else if (tab === 'enquiries' || tab === 'notifications') {
          const data = await api<{ enquiries: Lead[]; notifications: Job[] }>('/enquiries', options);
          if (!controller.signal.aborted) { setLeads(data.enquiries); setJobs(data.notifications); }
        } else if (tab === 'staff') {
          const data = await api<Account[]>('/staff', options);
          if (!controller.signal.aborted) setAccounts(data);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setFailedLoad(tab);
          setError(error instanceof Error ? error.message : 'Could not load the dashboard.');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void refresh();
    return () => controller.abort();
  }, [session, tab, filters, revision]);

  useEffect(() => {
    if (!session?.permissions.includes('orders:read') || !(tab === 'renewals' || tab === 'overview' && filters.segment === 'b2c')) {
      setRenewalsLoading(false);
      return;
    }
    const controller = new AbortController();
    setRenewalsLoading(true);
    setRenewalsError('');
    const query = new URLSearchParams({ band: tab === 'overview' ? 'upcoming' : renewalBand, page: String(tab === 'overview' ? 1 : renewalPage) });
    void api<RenewalReport>('/renewals?' + query, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setRenewals(data);
    }).catch(error => {
      if (!controller.signal.aborted) { setRenewals(null); setRenewalsError(error.message || 'Could not load renewal records.'); }
    }).finally(() => {
      if (!controller.signal.aborted) setRenewalsLoading(false);
    });
    return () => controller.abort();
  }, [session, tab, filters.segment, revision, renewalBand, renewalPage]);

  function showRenewals(band: RenewalBand) {
    setRenewalBand(band);
    setRenewalPage(1);
    if (tab !== 'renewals' || band !== renewalBand || renewalPage !== 1) setRenewals(null);
    setTab('renewals');
  }

  async function perform(request: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try { await request(); } catch (error) { setError(error instanceof Error ? error.message : 'Could not complete the action.'); }
    finally { setBusy(false); }
  }
  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    sessionRequest.current?.abort();
    void perform(async () => {
      await api('/login', json('POST', { email: values.get('email'), password: values.get('password') }));
      form.reset();
      setTab('overview');
      setSession(undefined);
      await loadSession();
    });
  }
  function saveStaff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    void perform(async () => {
      await api('/staff', json('POST', values));
      form.reset();
      setRevision(value => value + 1);
    });
  }
  function changeFilters(changes: Partial<Filters>) {
    setDashboard(null);
    setFailedLoad(null);
    setFilters(value => ({ ...value, page: 1, ...changes }));
  }
  async function openOrder(reference: string) {
    const [order] = await api<Order[]>('/orders?reference=' + encodeURIComponent(reference));
    if (!order) throw new Error('Order not found.');
    setActive(order);
  }

  const allowed = (permission: StaffSession['permissions'][number]) => session?.permissions.includes(permission);
  const tabs: { key: Tab; label: string; icon: LucideIcon; visible: boolean }[] = [
    { key: 'overview', label: 'Overview', icon: LayoutDashboard, visible: true },
    { key: 'orders', label: 'B2C operations', icon: Receipt, visible: !!allowed('orders:read') },
    { key: 'corporate', label: 'B2B operations', icon: Building2, visible: !!allowed('orders:read') },
    { key: 'renewals', label: 'Renewals', icon: CalendarClock, visible: !!allowed('orders:read') },
    { key: 'enquiries', label: 'Enquiries', icon: MessageSquareText, visible: !!allowed('enquiries') },
    { key: 'notifications', label: 'Notifications', icon: Bell, visible: !!allowed('notifications') },
    { key: 'agent', label: 'AI Operations Centre', icon: Bot, visible: !!allowed('agent:sandbox') },
    { key: 'staff', label: 'Staff access', icon: UsersRound, visible: !!allowed('staff') }
  ];
  const activeTab = tabs.find(item => item.key === tab);
  const corporateView = tab === 'corporate' || (tab === 'overview' || tab === 'orders') && filters.segment === 'b2b';
  const hasOrderFilters = Boolean(filters.q.trim() || filters.from || filters.to || filters.view !== 'all');
  const initials = session?.name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
  const dashboardPending = loading || (!dashboard && failedLoad !== tab);
  const renewalsPending = renewalsLoading || (!renewals && !renewalsError);
  const activeList = tab === 'staff' ? accounts : tab === 'notifications' ? jobs : leads;
  const activeListPending = loading || (!activeList && failedLoad !== tab);

  return <div className="admin-app">
    <header className="admin-header"><div className="admin-brand"><BrandLogo href="/" /><span>Staff workspace</span></div>
      <div className="admin-header-actions"><a href="/" className="admin-control">Website <ArrowUpRight size={15} aria-hidden="true" /></a>
        {session && <button className="admin-control" onClick={() => perform(async () => {
          await api('/logout', { method: 'POST' });
          setActive(null); showNavigation(false); setDashboard(null); setRenewals(null); setRenewalsError('');
          setLeads(null); setJobs(null); setAccounts(null); setFailedLoad(null); setSession(null);
        })}><LogOut size={16} aria-hidden="true" /> Sign out</button>}
      </div>
    </header>
    {session === undefined ? <div className="admin-shell">
      <aside className="admin-sidebar admin-skeleton-sidebar" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => <span key={index} className="admin-skeleton-bar" />)}
      </aside>
      <main className="admin-main">
        {sessionError ? <div className="admin-panel"><p className="form-error" role="alert">{sessionError}</p>
          <button type="button" className="admin-control" onClick={() => void loadSession()}>Retry session check</button></div>
          : <><div className="admin-skeleton-heading" aria-hidden="true"><span className="admin-skeleton-bar" /><span className="admin-skeleton-bar" /></div>
            <AdminSkeleton variant="metrics" label="Checking your staff session" /></>}
      </main>
    </div> : session === null ? <main className="admin-login"><span className="admin-icon"><ShieldCheck size={23} aria-hidden="true" /></span><h1>Staff sign-in</h1>
      <p>Sign in with your staff account.</p>
      <form className="stacked-form" onSubmit={login}>
        <label>Email<ValidatedInput name="email" type="email" autoComplete="username" required /></label>
        <PasswordField label="Password" autoComplete="current-password" />
        <button className="button" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {error && <div className="form-error" role="alert">{error}</div>}
      </form></main>
      : <div className="admin-shell">
        <aside className="admin-sidebar" ref={sidebarRef}>
          <button ref={navigationToggle} className="admin-nav-toggle" aria-expanded={navigation} aria-controls="admin-navigation" type="button" onClick={() => showNavigation(open => !open)}><Menu size={18} aria-hidden="true" /> Workspace menu <ChevronDown size={16} aria-hidden="true" /></button>
          <nav id="admin-navigation" aria-label="Admin workspace" className={navigation ? 'expanded' : ''}>
            <div className="admin-identity"><span aria-hidden="true">{initials}</span><p>{session.name}<small>{staffRoleLabels[session.role]}</small></p></div>
            <div className="admin-nav-items">
              {tabs.filter(item => item.visible).map(({ key, label, icon: Icon }) => <button key={key} type="button" aria-current={tab === key ? 'page' : undefined} onClick={() => {
                if (key === 'orders' && filters.segment !== 'b2c') changeFilters({ segment: 'b2c' });
                setTab(key);
                if (navigation) navigationToggle.current?.focus({ preventScroll: true });
                showNavigation(false);
              }}><Icon size={18} aria-hidden="true" />{label}</button>)}
            </div>
          </nav>
        </aside>
        <main className="admin-main">
          <div className="admin-title"><h1>{activeTab?.label}</h1>
            {!corporateView && <button className="admin-control" onClick={() => setRevision(value => value + 1)} disabled={loading || tab === 'renewals' && renewalsLoading}><RefreshCw size={16} aria-hidden="true" /> Refresh</button>}
          </div>
          {(tab === 'overview' || tab === 'orders') && allowed('orders:read') && <>
            <div className="admin-filters admin-filter-bar">
              <label>Customer segment<Dropdown value={filters.segment} onValueChange={choice => changeFilters({ segment: choice === 'b2b' ? 'b2b' : 'b2c', view: 'all' })}><option value="b2c">B2C retail</option><option value="b2b">B2B corporate</option></Dropdown></label>
              {filters.segment === 'b2c' && <>
                <AdminDateFilter label="From" value={filters.from} onChange={event => changeFilters({ from: event.target.value })} />
                <AdminDateFilter label="Through" value={filters.to} onChange={event => changeFilters({ to: event.target.value })} />
              </>}
            </div>
            {filters.segment === 'b2c' && <p className="admin-source admin-filter-source">{dashboard?.source ?? 'Retail orders'}{dashboard && ' · Refreshed ' + new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' }).format(new Date(dashboard.refreshedAt)) + ' WAT'}</p>}
            {tab === 'overview' && filters.segment === 'b2c' && (dashboardPending || renewalsPending ?
              <AdminSkeleton variant="metrics" label="Loading overview" /> : <div className="admin-metrics">
              {(Object.entries(orderViews) as [OrderView, string][]).map(([key, label]) => {
                const { icon: Icon, tone } = metricStyles[key];
                return <button key={key} type="button" className="admin-metric" disabled={!dashboard?.counts} onClick={() => { setSearch(''); changeFilters({ view: key, q: '' }); setTab('orders'); }}>
                  <span className="admin-metric-top"><span className="admin-icon" data-tone={tone}><Icon size={20} aria-hidden="true" /></span>{dashboard?.counts && <ArrowUpRight size={16} aria-hidden="true" />}</span>
                  <strong>{dashboard?.counts?.[key] ?? '—'}</strong><span className="admin-metric-label">{label}</span>
                </button>;
              })}
              {renewalMetrics.map(({ band, label, icon: Icon, tone }) =>
                <button key={band} type="button" className="admin-metric" onClick={() => showRenewals(band)}>
                  <span className="admin-metric-top"><span className="admin-icon" data-tone={tone}><Icon size={20} aria-hidden="true" /></span><ArrowUpRight size={16} aria-hidden="true" /></span>
                  <strong>{renewals?.counts[band] ?? '—'}</strong><span className="admin-metric-label">{label}</span>
                  <small>{renewalsError ? 'Could not load' : band === 'upcoming' ? 'Next 30 days' : 'Before today'}</small>
                </button>)}
              <div className="admin-metric admin-metric-unavailable"><span className="admin-icon"><ShieldCheck size={20} aria-hidden="true" /></span><span className="admin-metric-label">Approvals awaiting action</span><small>Source unavailable</small></div>
            </div>)}
            {tab === 'orders' && filters.segment === 'b2c' && <>
              <form className="admin-filters admin-filter-bar admin-order-search" onSubmit={event => { event.preventDefault(); changeFilters({ q: search }); }}>
                <label>Search orders<input type="search" value={search} maxLength={100} placeholder="Reference, contact or vehicle" onChange={event => setSearch(event.target.value)} /></label>
                <label>Status<Dropdown value={filters.view} onValueChange={choice => changeFilters({ view: choice as OrderView })}>{Object.entries(orderViews).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Dropdown></label>
                <button className="button button-small"><Search size={16} aria-hidden="true" /> Search</button>
              </form>
              {dashboardPending ? <AdminSkeleton label="Loading retail orders" /> : dashboard && (dashboard.orders.length ? <div className="admin-table" role="region" aria-label="Retail orders" tabIndex={0}><table><thead><tr><th scope="col">Order / customer</th><th scope="col">Vehicle / services</th><th scope="col">Amount / payment</th><th scope="col">Processing</th><th scope="col">Documents / delivery</th><th scope="col">Details</th></tr></thead>
                <tbody>{dashboard.orders.map(row => <tr key={row._id}><td><b>{row.reference}</b><small>{row.name} · {row.email}</small><small>Contact unverified</small></td>
                  <td>{row.make} · {row.plate}<small>{row.services?.map(id => services.find(service => service.id === id)?.name ?? id).join(', ') || 'Insurance'}</small></td>
                  <td><strong className="admin-amount">{money(row.total, true)}</strong><small>{row.paymentVerified ? 'Payment verified' : 'Payment unverified'}</small></td>
                  <td><span className="admin-status" data-tone={orderStatusTone(row.status, row.paymentVerified)}>{orderStatus(row.status, row.paymentVerified)}</span></td>
                  <td>{row.documentsCreated ? 'Documents created' : 'Awaiting documents'}<small>{row.delivery}</small></td>
                  <td><button className="admin-control" type="button" aria-label={'Open order ' + row.reference} disabled={busy} onClick={() => perform(() => openOrder(row.reference))}>Open <ArrowRight size={14} aria-hidden="true" /></button></td>
                </tr>)}</tbody></table></div>
                : !loading && !error && (hasOrderFilters
                  ? <EmptyState icon={Search} title="No matching orders" description="Try a different search, date range, or order status."
                    action={{ label: 'Clear filters', onClick: () => { setSearch(''); changeFilters({ q: '', from: '', to: '', view: 'all' }); } }} />
                  : <EmptyState icon={Receipt} title="No retail orders yet" description="Customer orders will appear here after they’re placed." />))}
              {!dashboardPending && dashboard && dashboard.total > 0 && <div className="admin-pagination"><span>{dashboard.total} orders · Page {dashboard.page} of {Math.max(1, Math.ceil(dashboard.total / dashboard.pageSize))}</span>
                <button type="button" disabled={dashboard.page <= 1} onClick={() => changeFilters({ page: dashboard.page - 1 })}>Previous</button>
                <button type="button" disabled={dashboard.page * dashboard.pageSize >= dashboard.total} onClick={() => changeFilters({ page: dashboard.page + 1 })}>Next</button>
              </div>}
            </>}
          </>}
          {tab === 'corporate' && allowed('staff') && <CorporateAccountsAdmin />}
          {corporateView && allowed('orders:read') && <CorporateRegister onViewRetail={() => { changeFilters({ segment: 'b2c', view: 'all' }); setTab('orders'); }} />}
          {tab === 'renewals' && allowed('orders:read') && <>
            <div className="admin-filters admin-filter-bar">
              <label>Expiry filter<Dropdown value={renewalBand} onValueChange={choice => showRenewals(choice as RenewalBand)}>
                {Object.entries(renewalBands).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
              </Dropdown></label>
              {renewals && <button type="button" className="admin-control" onClick={() => showRenewals('unknown')}>Unknown expiry · {renewals.counts.unknown}</button>}
            </div>
            <p className="admin-source admin-filter-source">B2C issued documents · Africa/Lagos{renewals && ' · Refreshed ' + new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' }).format(new Date(renewals.refreshedAt)) + ' WAT'}</p>
            {renewalsError && <p className="form-error" role="alert">{renewalsError}</p>}
            {renewalsPending ? <AdminSkeleton label="Loading renewal records" /> : renewals && <>
              {renewals.rows.length ? <div className="admin-table" role="region" aria-label="Retail renewal register" tabIndex={0}><table>
                <thead><tr><th scope="col">Vehicle</th><th scope="col">Document</th><th scope="col">Expiry date</th><th scope="col">Days remaining</th><th scope="col">Status</th><th scope="col">Source</th></tr></thead>
                <tbody>{renewals.rows.map((row, index) => {
                  const status = renewalStatus(row.daysRemaining);
                  return <tr key={row.reference + '-' + index}>
                    <td>{row.plate || 'Unlisted'}<small>{row.make}</small></td>
                    <td>{documentTypeName(row.documentType)}<small>{row.documentName}</small></td>
                    <td>{row.expiryDate ?? '—'}</td>
                    <td>{row.daysRemaining === null ? '—' : row.daysRemaining < 0 ? Math.abs(row.daysRemaining) + ' overdue' : row.daysRemaining}</td>
                    <td><span className="admin-status" data-tone={status.tone}>{status.label}</span></td>
                    <td><button type="button" className="admin-control" disabled={busy} onClick={() => perform(() => openOrder(row.reference))}>{row.reference}<ArrowRight size={14} aria-hidden="true" /></button></td>
                  </tr>;
                })}</tbody>
              </table></div> : !renewalsLoading && <EmptyState icon={CalendarClock}
                title={renewalBand === 'unknown' ? 'No documents with unknown expiry' : 'No renewals in this range'}
                description={renewalBand === 'unknown' ? undefined : 'Try another expiry filter to check a different period.'} />}
              {renewals.total > 0 && <div className="admin-pagination"><span>{renewals.total} documents · Page {renewals.page} of {Math.max(1, Math.ceil(renewals.total / renewals.pageSize))}</span>
                <button type="button" disabled={renewalsLoading || renewals.page <= 1} onClick={() => setRenewalPage(renewals.page - 1)}>Previous</button>
                <button type="button" disabled={renewalsLoading || renewals.page * renewals.pageSize >= renewals.total} onClick={() => setRenewalPage(renewals.page + 1)}>Next</button>
              </div>}
            </>}
          </>}
          {tab === 'overview' && !allowed('orders:read') && <EmptyState icon={ShieldCheck} title="Order metrics are restricted" description="Open a section available to your staff role from the workspace menu." />}
          {tab === 'agent' && allowed('agent:sandbox') && <AdminAgent />}
          {tab === 'staff' && (activeListPending ? <AdminSkeleton variant="form" label="Loading staff accounts" /> : <section className="admin-panel"><h2>Staff accounts</h2>
            <form className="stacked-form" onSubmit={saveStaff}><label>Full name<ValidatedInput name="name" minLength={2} maxLength={100} required /></label><label>Staff email<ValidatedInput name="email" type="email" required /></label>
              <label>Role<Dropdown name="role">{staffRoles.filter(role => role !== 'super-admin').map(role => <option value={role} key={role}>{staffRoleLabels[role]}</option>)}<option value="super-admin">Super admin</option></Dropdown></label>
              <PasswordField label="Set an initial password" autoComplete="new-password" />
              <button className="button button-small" disabled={busy}>Create staff account</button>
            </form>
            {accounts?.map(account => <div className="admin-file" key={account._id}><strong>{account.name}</strong><p>{account.email} · {staffRoleLabels[account.role]} · {account.active ? 'Active' : 'Disabled'}</p>
              {account._id !== session.id && account._id !== 'initial-super-admin' && <button className="text-link" type="button" disabled={busy} onClick={() => {
                if (window.confirm((account.active ? 'Disable ' : 'Enable ') + account.name + '?')) void perform(async () => {
                  await api('/staff', json('PATCH', { id: account._id, active: !account.active }));
                  setRevision(value => value + 1);
                });
              }}>{account.active ? 'Disable access' : 'Enable access'}</button>}
            </div>)}
          </section>)}
          {tab === 'enquiries' && (activeListPending ? <AdminSkeleton label="Loading enquiries" /> : leads && (leads.length ? <div className="admin-leads">{leads.map(lead => <article key={lead._id}><h3>{lead.company || lead.name}</h3><p>{lead.kind} · {lead.email} · {lead.phone}</p><p>{lead.documents?.join(', ')}</p><p className="lead-message">{lead.message}</p><ArchiveStatus record={lead} />
            <Dropdown aria-label="Enquiry status" value={lead.status} disabled={busy} onValueChange={status => {
              void perform(async () => { await api('/enquiries', json('PATCH', { id: lead._id, status })); setRevision(value => value + 1); });
            }}><option value="new">New</option><option value="contacted">Contacted</option><option value="resolved">Resolved</option></Dropdown>
          </article>)}</div> : !error && <EmptyState icon={MessageSquareText} title="No enquiries yet" description="Enquiries assigned to your scope will appear here." />))}
          {tab === 'notifications' && (activeListPending ? <AdminSkeleton label="Loading notifications" /> : jobs && (jobs.length ? <div className="admin-leads">{jobs.map(job => <article key={job.key}><h3>{job.subject}</h3><p>{job.lastError || 'Queued for delivery'}</p><small>{job.attempts} delivery attempts</small></article>)}</div>
            : !error && <EmptyState icon={Bell} title="No pending notifications" />))}
        </main>
      </div>}
    {session && error && <div className="admin-error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    {active && session && <OrderDialog key={active.reference} order={active} session={session} onClose={() => setActive(null)} onChange={async order => { await openOrder(order.reference); setRevision(value => value + 1); }} />}
  </div>;
}
