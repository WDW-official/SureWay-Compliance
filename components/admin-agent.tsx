'use client';

import { useEffect, useState, type FormEvent } from 'react';

type Result = {
  answer: string;
  sources: string[];
  usage: { inputTokens: number; outputTokens: number } | null;
};

const examples = [
  'Summarise the sample retail orders from the last 7 days.',
  'Compare the document fees and service charges for an SUV.'
];

export default function AdminAgent() {
  const [config, setConfig] = useState<{ enabled: boolean; mode: 'hosted' | 'responses' | null; model: string | null }>();
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/admin/agent', { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Could not load agent access.');
      setConfig(await response.json());
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not load agent access.');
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

  const hosted = config?.mode === 'hosted';
  return <section className="admin-panel" aria-labelledby="master-agent-title">
    <h2 id="master-agent-title">Master Operations Agent</h2>
    <p className="admin-source">{hosted ? 'Local sandbox · Saved OpenAI agent · Text-only' : 'Local sandbox · Fictional orders and public SureWay pricing'}</p>
    {config ? <p>{config.enabled ? hosted ? 'Ready to run' : 'Ready · ' + config.model : 'Sandbox unavailable. Check your localhost development configuration.'}</p> : !error && <p role="status">Checking access…</p>}
    {config?.enabled && <>
      {!hosted && <div className="admin-filters">
        {examples.map(example => <button key={example} className="text-link" type="button" disabled={busy} onClick={() => setQuestion(example)}>{example}</button>)}
      </div>}
      <form className="stacked-form" onSubmit={ask}>
        <label>Question<textarea value={question} onChange={event => setQuestion(event.target.value)} maxLength={500} required disabled={busy} /></label>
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
    <p className="admin-source">Provider credit · Unavailable</p>
  </section>;
}
