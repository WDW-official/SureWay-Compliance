'use client';

import type { PeriodInput } from '@/lib/agent-report-period';
import { ValidatedInput, ValidatedTextarea } from '@/components/validated-field';
import Dropdown from '@/components/dropdown';

import { Bot, CircleCheck, FileText, FlaskConical, FolderOpen, LoaderCircle, Radio, RefreshCw, SendHorizontal } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import AdminSkeleton from './admin-skeleton';

type Result = {
  answer: string;
  sources: string[];
  usage: { inputTokens: number; outputTokens: number } | null;
};
type DriveFile = { id: string; title: string; mimeType: string };
type DriveResult = { folder: DriveFile; files: DriveFile[] };
type LiveSource = 'retail' | 'drive' | 'both';
type LiveResult = {
  report?: { from: string; to: string; generatedAt: string } | null;
  traceId?: string;
  answer: string; sources: string[]; proposal: { reference: string; token: string; description?: string } | null };

const examples = [
  'Summarise the sample retail orders from the last 7 days.',
  'Compare the document fees and service charges for an SUV.'
];

const driveFileKinds: Record<string, string> = {
  'application/pdf': 'PDF',
  'application/vnd.google-apps.folder': 'Folder',
  'application/vnd.google-apps.document': 'Google Docs',
  'application/vnd.google-apps.spreadsheet': 'Google Sheets',
  'application/vnd.google-apps.presentation': 'Google Slides'
};

export default function AdminAgent() {
  const [view, setView] = useState<'live' | 'sandbox'>('live');
  const [config, setConfig] = useState<{
    enabled: boolean; mode: 'hosted' | 'responses' | null; model: string | null;
    automation?: { channels?: { conflict: boolean; messagingConfigured: boolean; webhookConfigured: boolean; voicePrepared: boolean };
      dispatch: boolean; reminders: boolean; replies: boolean };
    liveQuestionAvailable: boolean; driveTestAvailable: boolean; driveTestSetupMessage: string | null;
  }>();
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [configError, setConfigError] = useState('');
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveResult, setDriveResult] = useState<DriveResult>();
  const [driveError, setDriveError] = useState('');
  const [liveSource, setLiveSource] = useState<LiveSource>('retail');
  const [period, setPeriod] = useState<PeriodInput['kind'] | 'auto'>('auto');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
  const [liveQuestion, setLiveQuestion] = useState('');
  const [liveResult, setLiveResult] = useState<LiveResult>();
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveError, setLiveError] = useState('');
  const [queueNotice, setQueueNotice] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/admin/agent', { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Could not load agent access.');
      setConfig(await response.json());
    }).catch(() => {
      if (!controller.signal.aborted) setConfigError('Could not load agent access.');
    });
    return () => controller.abort();
  }, []);

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const response = await fetch('/api/admin/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Could not run the agent.');
      setResult(data);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not run the agent.');
    } finally {
      setBusy(false);
    }
  }

  async function testDrive() {
    setDriveBusy(true);
    setDriveResult(undefined);
    setDriveError('');
    try {
      const response = await fetch('/api/admin/agent/drive-test', { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Could not test the Google Drive connection.');
      setDriveResult(data);
    } catch (error) {
      setDriveError(error instanceof Error ? error.message : 'Could not test the Google Drive connection.');
    } finally {
      setDriveBusy(false);
    }
  }

  async function runLiveAction(action: { action: 'ask'; source: LiveSource; question: string; period?: PeriodInput } | { action: 'confirm-review' | 'confirm-operation'; token: string }) {
    setLiveBusy(true);
    setLiveError('');
    setQueueNotice('');
    if (action.action === 'ask') setLiveResult(undefined);
    try {
      const response = await fetch('/api/admin/agent/live', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Could not complete the live request.');
      if (action.action === 'ask') setLiveResult(data);
      else {
        setLiveResult(current => current && { ...current, proposal: null });
        setQueueNotice(data.description ? `Queued for ${data.reference} · ${data.description}. Check the order for progress.` : `AI review queued for ${data.reference}.`);
      }
    } catch (error) {
      setLiveError(error instanceof Error ? error.message : 'Could not complete the live request.');
    } finally {
      setLiveBusy(false);
    }
  }

  const hosted = config?.mode === 'hosted';
  const driveStatus = driveBusy ? 'Checking' : driveError ? 'Test failed' : driveResult ? 'Connected' :
    config?.driveTestAvailable ? 'Ready to test' : 'Needs setup';
  return <section className="agent-workspace" aria-labelledby="master-agent-title">
    <header className="agent-header">
      <div className="agent-heading">
        <span className="agent-mark"><Bot size={24} aria-hidden="true" /></span>
        <h2 id="master-agent-title">Master Operations Agent</h2>
      </div>
      <div className="agent-mode-switch" role="group" aria-label="Agent mode">
        <button type="button" className="admin-control" aria-pressed={view === 'live'} onClick={() => setView('live')}><Radio size={15} aria-hidden="true" />Live</button>
        <button type="button" className="admin-control" aria-pressed={view === 'sandbox'} onClick={() => setView('sandbox')}><FlaskConical size={15} aria-hidden="true" />Sandbox</button>
      </div>
    </header>
    {configError && <p className="form-error" role="alert">{configError}</p>}
    {!config && !configError && <AdminSkeleton variant="form" label="Checking agent access" />}
    {view === 'live' && config && <div className="agent-layout">
      <div className="agent-main">
        <section className="agent-card" aria-labelledby="live-questions-title">
          <h3 id="live-questions-title">Ask the live agent</h3>
          {config.liveQuestionAvailable ? <form className="agent-form" onSubmit={event => {
            event.preventDefault();
            const selected = liveSource === 'drive' || period === 'auto' ? undefined :
              period === 'custom' ? { kind: period, from, to } : { kind: period };
            void runLiveAction({ action: 'ask', source: liveSource, question: liveQuestion, period: selected });
          }}>
            <label className="agent-source-field">Data source<Dropdown value={liveSource} disabled={liveBusy} onValueChange={choice => { setLiveSource(choice as LiveSource); setLiveResult(undefined); }}>
              <option value="retail">Retail orders</option>
              <option value="drive" disabled={!config.driveTestAvailable}>Google Drive folder</option>
              <option value="both" disabled={!config.driveTestAvailable}>Retail orders and Google Drive</option>
            </Dropdown></label>
            {liveSource !== 'drive' && <>
              <label className="agent-source-field">Retail reporting period (Lagos)
                <Dropdown value={period} disabled={liveBusy} onValueChange={value => {
                  setPeriod(value as typeof period); setLiveResult(undefined); setLiveError('');
                }}>
                  <option value="auto">From question or last 30 days</option>
                  <option value="today">Today</option>
                  <option value="yesterday">Yesterday</option>
                  <option value="last_7_days">Last 7 days</option>
                  <option value="last_30_days">Last 30 days</option>
                  <option value="custom">Custom dates</option>
                </Dropdown>
              </label>
              {period === 'custom' && <>
                <label className="agent-source-field">From
                  <ValidatedInput type="date" required max={today} value={from} disabled={liveBusy}
                    onChange={e => { setFrom(e.target.value); setLiveResult(undefined); }} />
                </label>
                <label className="agent-source-field">Through
                  <ValidatedInput type="date" required min={from} max={today} value={to} disabled={liveBusy}
                    onChange={e => { setTo(e.target.value); setLiveResult(undefined); }} />
                </label>
              </>}
            </>}
            <label>Question or request<ValidatedTextarea value={liveQuestion} onChange={event => { setLiveQuestion(event.target.value); setLiveResult(undefined); }}
              maxLength={800} required disabled={liveBusy} placeholder="How many retail orders were placed in the last 7 days?" /></label>
            <div className="agent-form-footer">
              <p>Include one order reference to check QA, request corrections, dispatch approved services, remind overdue vendors or retry a failed delivery or Drive archive. Keep contact details and credentials out of the question.</p>
              <button className="button button-small" disabled={liveBusy || !liveQuestion.trim()}>
                {liveBusy ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <SendHorizontal size={16} aria-hidden="true" />}
                {liveBusy ? 'Working…' : 'Ask live agent'}
              </button>
            </div>
          </form> : <p className="agent-notice" role="status">Configure the hosted Master Operations Agent on the server to ask live questions.</p>}
          {liveError && <p className="form-error" role="alert">{liveError}</p>}
        </section>
        {queueNotice && <p className="agent-card agent-state agent-success" role="status"><CircleCheck size={16} aria-hidden="true" />{queueNotice}</p>}
        {liveResult && <article className="agent-card agent-answer" aria-live="polite">
          <h3>Agent response</h3>
          {liveResult.report && <p><strong>{liveResult.report.from} – {liveResult.report.to}</strong> · Africa/Lagos<br />
            Generated {new Date(liveResult.report.generatedAt).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' })} WAT</p>}
          {liveResult.traceId && <small>Trace · {liveResult.traceId}</small>}
          <p className="agent-answer-text">{liveResult.answer}</p>
          <div className="agent-answer-sources"><strong>Sources</strong><ul>{liveResult.sources.map(source => <li key={source}>{source}</li>)}</ul></div>
          {liveResult.proposal && <div className="agent-proposal">
            <div><h4>Confirm action · {liveResult.proposal.reference}</h4><p>{liveResult.proposal.description || 'Queue an AI review'}</p><small>Confirmation expires in five minutes.</small></div>
            <div className="agent-actions">
              <button type="button" className="admin-control" disabled={liveBusy}
                onClick={() => setLiveResult({ ...liveResult, proposal: null })}>Cancel</button>
              <button type="button" className="button button-small" disabled={liveBusy} onClick={() => {
                if (liveResult.proposal) void runLiveAction({ action: liveResult.proposal.description ? 'confirm-operation' : 'confirm-review', token: liveResult.proposal.token });
              }}>Confirm and queue</button>
            </div>
          </div>}
        </article>}
      </div>
      <section className="agent-card agent-drive" aria-labelledby="live-drive-title">
        {config.automation && <div className="agent-drive-result">
          <h3>WhatsApp automation</h3>
          {config.automation.channels && <>
            {config.automation.channels.conflict && <p role="alert">Messaging blocked. Assign different phone number IDs for messaging and voice.</p>}
            <p>1 · Meta messaging <strong>{config.automation.channels.messagingConfigured ? 'Configured' : 'Setup incomplete'}</strong></p>
            <p>Inbound webhook <strong>{config.automation.channels.webhookConfigured ? 'Configured' : 'Setup incomplete'}</strong></p>
            <p>2 · ElevenLabs voice <strong>{config.automation.channels.voicePrepared ? 'IDs configured · calls disabled' : 'Not connected'}</strong></p>
          </>}
          <p>Vendor dispatch <strong>{config.automation.dispatch ? 'On' : 'Off'}</strong></p>
          <p>Overdue reminders <strong>{config.automation.reminders ? 'On' : 'Off'}</strong></p>
          <p>Customer replies <strong>{config.automation.replies ? 'On' : 'Off'}</strong></p>
          <small>These settings reflect server configuration. Check Communications for delivery results.</small>
        </div>}
        <div className="agent-drive-heading">
          <span className="agent-drive-icon"><FolderOpen size={19} aria-hidden="true" /></span>
          <div><h3 id="live-drive-title">Google Drive</h3><p>Read-only connection</p></div>
        </div>
        <p className="agent-status" data-state={driveBusy ? 'pending' : driveError ? 'error' : driveResult ? 'connected' : 'idle'} role="status">{driveStatus}</p>
        {config.driveTestAvailable ? <button type="button" className="admin-control agent-test" disabled={driveBusy} onClick={testDrive}>
          {driveBusy ? 'Testing connection…' : 'Test connection'}
          {driveBusy ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
        </button> : <p className="agent-notice">{config.driveTestSetupMessage ?? 'The Drive connection is unavailable.'}</p>}
        {driveError && <p className="form-error" role="alert">{driveError}</p>}
        {driveResult && <div className="agent-drive-result" aria-live="polite">
          <p><strong>{driveResult.folder.title}</strong><span>{driveResult.files.length} {driveResult.files.length === 1 ? 'item' : 'items'}</span></p>
          <p className="agent-folder-id">Folder ID · {driveResult.folder.id}</p>
          {!!driveResult.files.length && <ul>{driveResult.files.map(file => <li key={file.id}>
            <FileText size={16} aria-hidden="true" /><div><strong>{file.title}</strong><small title={file.mimeType}>{driveFileKinds[file.mimeType] ?? 'File'}</small></div>
          </li>)}</ul>}
        </div>}
      </section>
    </div>}
    {view === 'sandbox' && config && <div className="agent-main agent-sandbox">
      <section className="agent-card" aria-labelledby="agent-sandbox-title">
        <h3 id="agent-sandbox-title">Text-only sandbox</h3>
        {config.enabled ? <>
          {!hosted && <p className="agent-model">{config.model}</p>}
          <form className="agent-form" onSubmit={ask}>
            <label>Sandbox question<ValidatedTextarea value={question} onChange={event => setQuestion(event.target.value)} maxLength={500} required disabled={busy} /></label>
            {!hosted && <div className="agent-examples">
              {examples.map(example => <button key={example} className="admin-control" type="button" disabled={busy} onClick={() => setQuestion(example)}>{example}</button>)}
            </div>}
            <div className="agent-form-footer"><p>Use fictional details and keep credentials out of questions sent to OpenAI.</p>
              <button className="button button-small" disabled={busy || !question.trim()}>
                {busy ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <SendHorizontal size={16} aria-hidden="true" />}
                {busy ? 'Running…' : 'Run sandbox'}
              </button>
            </div>
          </form>
        </> : <p className="agent-notice" role="status">Check the server’s OpenAI settings and APP_URL to enable the sandbox.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </section>
      {result && <article className="agent-card agent-answer" aria-live="polite">
        <h3>Sandbox response</h3>
        <p className="agent-answer-text">{result.answer}</p>
        {!!result.sources.length && <div className="agent-answer-sources"><strong>Sources</strong><ul>{result.sources.map(source => <li key={source}>{source}</li>)}</ul></div>}
        {result.usage && <p className="agent-model">{result.usage.inputTokens} input tokens · {result.usage.outputTokens} output tokens</p>}
      </article>}
    </div>}
  </section>;
}
