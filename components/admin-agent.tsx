'use client';

import { useEffect, useState, type FormEvent } from 'react';

type Result = {
  answer: string;
  sources: string[];
  usage: { inputTokens: number; outputTokens: number } | null;
};
type DriveFile = { id: string; title: string; mimeType: string };
type DriveResult = { folder: DriveFile; files: DriveFile[] };

const examples = [
  'Summarise the sample retail orders from the last 7 days.',
  'Compare the document fees and service charges for an SUV.'
];

export default function AdminAgent() {
  const [view, setView] = useState<'live' | 'sandbox'>('live');
  const [config, setConfig] = useState<{
    enabled: boolean; mode: 'hosted' | 'responses' | null; model: string | null;
    driveTestAvailable: boolean; driveTestSetupMessage: string | null;
  }>();
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [configError, setConfigError] = useState('');
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveResult, setDriveResult] = useState<DriveResult>();
  const [driveError, setDriveError] = useState('');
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

  const hosted = config?.mode === 'hosted';
  return <section className="admin-panel" aria-labelledby="master-agent-title">
    <h2 id="master-agent-title">Master Operations Agent</h2>
    <div className="agent-mode-switch" role="group" aria-label="Agent mode">
      <button type="button" className="admin-control" aria-pressed={view === 'live'} onClick={() => setView('live')}>Live</button>
      <button type="button" className="admin-control" aria-pressed={view === 'sandbox'} onClick={() => setView('sandbox')}>Sandbox</button>
    </div>
    {configError && <p className="form-error" role="alert">{configError}</p>}
    {!config && !configError && <p role="status">Checking access…</p>}
    {view === 'live' && config && <section className="admin-file" aria-labelledby="live-drive-title">
      <h3 id="live-drive-title">Live Google Drive connection</h3>
      <p role="status">{driveBusy ? 'Checking the saved Drive connection…' : driveResult ? 'Connected' : driveError ? 'Test failed' :
        config.driveTestAvailable ? 'Ready to test' : config.driveTestSetupMessage ?? 'Unavailable'}</p>
      {config.driveTestAvailable && <button type="button" className="button button-small" disabled={driveBusy} onClick={testDrive}>
        {driveBusy ? 'Testing…' : 'Test live Google Drive connection'}
      </button>}
      {driveError && <p className="form-error" role="alert">{driveError}</p>}
      {driveResult && <div aria-live="polite">
        <p><strong>{driveResult.folder.title}</strong> · {driveResult.files.length} {driveResult.files.length === 1 ? 'item' : 'items'}</p>
        <p className="admin-source">Folder ID · {driveResult.folder.id}</p>
        {!!driveResult.files.length && <ul className="admin-documents">{driveResult.files.map(file =>
          <li key={file.id}>{file.title} · {file.mimeType}</li>
        )}</ul>}
      </div>}
    </section>}
    {view === 'sandbox' && config && <section aria-labelledby="agent-sandbox-title">
      <h3 id="agent-sandbox-title">Text-only sandbox</h3>
      <p>{config.enabled ? hosted ? 'Ready to run' : 'Ready · ' + config.model : 'Sandbox unavailable. Check the server’s OpenAI settings and APP_URL.'}</p>
      {config.enabled && <>
        {!hosted && <div className="admin-filters">
          {examples.map(example => <button key={example} className="text-link" type="button" disabled={busy} onClick={() => setQuestion(example)}>{example}</button>)}
        </div>}
        <form className="stacked-form" onSubmit={ask}>
          <label>Sandbox question<textarea value={question} onChange={event => setQuestion(event.target.value)} maxLength={500} required disabled={busy} /></label>
          <p className="admin-source">Questions go to OpenAI. Use fictional details and keep credentials out.</p>
          <button className="button button-small" disabled={busy || !question.trim()}>{busy ? 'Running…' : 'Run sandbox'}</button>
        </form>
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {result && <div className="admin-file" aria-live="polite">
        <p style={{ whiteSpace: 'pre-wrap' }}>{result.answer}</p>
        {!!result.sources.length && <p className="admin-source">Sources · {result.sources.join(' · ')}</p>}
        <p className="admin-source">{result.usage ? result.usage.inputTokens + ' input tokens · ' + result.usage.outputTokens + ' output tokens' : 'Token usage unavailable'}</p>
      </div>}
    </section>}
  </section>;
}
