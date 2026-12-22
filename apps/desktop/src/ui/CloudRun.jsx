import { useEffect, useRef, useState } from 'react';
import { Working } from './Activity.jsx';
import { CLOUD_ACTIVE, CLOUD_LABEL, cloudCostText, mergeCloudView, newCloudRun } from './cloud-run.mjs';

const errorText = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// A run that works in the cloud, followed from the database: the window can close and any device signed in to the
// account picks it up from the same message. Same look as a team run (TeamRun.jsx).
export function CloudRunCard({ runId, startedAt, onOpenLink, notify }) {
  const api = window.orqestra?.cloud;
  const [run, setRun] = useState(() => newCloudRun(runId, startedAt));
  const [file, setFile] = useState(null);
  const after = useRef(0);
  const active = CLOUD_ACTIVE.includes(run.status);
  useEffect(() => {
    if (!api) return undefined;
    let live = true;
    let timer = null;
    const poll = async () => {
      try {
        const view = await api.view(runId, after.current);
        if (!live) return;
        if (view) setRun((r) => { const next = mergeCloudView(r, view); after.current = next.after; return next; });
        const still = !view || CLOUD_ACTIVE.includes(view.run.status) || !view.cost;
        if (still) timer = setTimeout(poll, view && CLOUD_ACTIVE.includes(view.run.status) ? 2500 : 10_000);
      } catch {
        if (live) timer = setTimeout(poll, 10_000);
      }
    };
    void poll();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [runId]);
  if (!api) return <div className="team-card chat-work-inline" role="group" aria-label="Cloud work"><p className="chat-work-notice">This work runs in the cloud. Sign in to Orqestra to follow it.</p></div>;
  const answer = (q, allow) => api.answer(q.id, allow).then(() => setRun((r) => ({ ...r, questions: r.questions.filter((x) => x.id !== q.id) }))).catch((e) => notify?.(errorText(e)));
  const stop = () => api.stop(runId).then((s) => notify?.(s === 'cancelled' ? 'Cancelled before it started.' : 'Stopping after the current step.')).catch((e) => notify?.(errorText(e)));
  const open = (path) => api.file(runId, path).then(setFile).catch((e) => notify?.(errorText(e)));
  const cost = cloudCostText(run.cost);
  const agents = Object.values(run.agents);
  const ended = !active;
  return (
    <div className={`team-card team-${active ? 'running' : run.status === 'done' ? 'done' : 'failed'} chat-work-inline`} role="group" aria-label="Cloud work">
      {run.questions.map((q) => <div key={q.id} className="chat-work-notice" role="status"><strong>{q.agent}: {q.title}</strong><small className="team-note-full">{q.detail}</small><span className="team-actions"><button type="button" className="shell-button" onClick={() => void answer(q, true)}>Allow</button><button type="button" className="shell-button" onClick={() => void answer(q, false)}>Don't allow</button></span></div>)}
      {ended && run.status !== 'done' && <p className="chat-work-notice" role="status">{run.summary || CLOUD_LABEL[run.status]}</p>}
      <div className="chat-work-toolbar">
        {active && <Working label={run.stopRequested ? 'Stopping' : CLOUD_LABEL[run.status]} since={run.startedAt} className="team-working" />}
        <div className="team-foot">
          <span className="team-actions">
            {active && !run.stopRequested && <button type="button" className="shell-button" onClick={() => void stop()}>Stop</button>}
            {run.previews.filter((p) => p.token).slice(0, 1).map((p) => <button key={p.token} type="button" className="shell-button" onClick={() => void api.preview(runId, p.token).then((url) => onOpenLink?.(url)).catch((e) => notify?.(errorText(e)))}>Open preview</button>)}
          </span>
          {cost && <span className="team-took" title={cost.parts.join(' · ')}>{cost.total}</span>}
        </div>
      </div>
      <details className="chat-work-disclosure">
        <summary>Details</summary>
        <div className="chat-work-details">
          <div className="team-head"><strong>{CLOUD_LABEL[run.status] || run.status}</strong>{run.attempt > 1 ? <span className="team-took">attempt {run.attempt}</span> : null}<span className="team-goal">Cloud · isolated container</span></div>
          {ended && run.summary && run.status === 'done' && <p className="team-note-full">{run.summary}</p>}
          {cost && <p className="agent-muted">{cost.total}: {cost.parts.join(' · ')}</p>}
          {agents.length > 0 && <ul className="team-tasks">{agents.map((a) => <li key={a.id} className="team-task"><span className="team-chip">{a.status || 'working'}</span><div className="team-task-main"><strong>{a.name}</strong><span>{a.role}</span>{a.summary && <small className="team-note-full">{a.summary}</small>}</div></li>)}</ul>}
          {run.steps.length > 0 && <ul className="team-log">{run.steps.slice(-30).map((s) => <li key={s.id}>{s.agent ? <strong>{s.agent}: </strong> : null}{s.text}</li>)}</ul>}
          {run.files.length > 0 && <div className="plan-files">{run.files.slice(0, 100).map((f) => <button key={f} type="button" className="provider-text-link" onClick={() => void open(f)}><code>{f}</code></button>)}</div>}
          {file && <div className="cloud-file"><div className="team-head"><strong>{file.path}</strong><button type="button" className="provider-text-link" onClick={() => setFile(null)}>Close</button></div>{file.text === null ? <p className="agent-muted">Not a text file ({file.bytes} bytes).</p> : <pre>{file.text.slice(0, 200_000)}</pre>}</div>}
        </div>
      </details>
    </div>
  );
}
