import React, { useCallback, useEffect, useRef, useState } from 'react';
import { requestProblem, HOST_BUSY } from './hosting-ui.mjs';
import { capacityNote, capacityRows, overviewControls, overviewStatus, plainProblem, projectDetail, projectLabel, sortProjects, visibleProjects } from './hosting-overview.mjs';
import { sharedProjectsOf } from './teams-ui.mjs';

// The Hosting page: every project this person hosts, also those that are no longer on this computer, with Start and Stop.
// The window only asks; the hosting worker does the work and reports back.
const message = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// Two people can have a project with the same id, so a row is told apart by both.
const rowId = (p) => `${p.ownerId}/${p.project}`;

export function HostingPage({ projects, Icon, notify, onBack }) {
  const api = window.orqestra?.hosting;
  const [data, setData] = useState(null);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState('');
  const [working, setWorking] = useState('');
  const [failed, setFailed] = useState({});
  const [loading, setLoading] = useState(false);
  const latest = useRef(null);
  const [shared, setShared] = useState([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (!(await api.available())) { setSignedOut(true); return; }
      // Names for shared projects that are not on this computer; the rows are shown without them if this fails.
      const [next, teams] = await Promise.all([api.overview(), window.orqestra.teams?.status(false).catch(() => null)]);
      setShared(sharedProjectsOf(teams).map((s) => ({ id: s.id, name: s.name, sharedProjectId: s.id })));
      latest.current = next;
      setSignedOut(false);
      setData(next);
      setError('');
    } catch (e) { setError(message(e)); } finally { setLoading(false); }
  }, [api]);

  // Every few seconds while something is going on, every now and then otherwise.
  useEffect(() => {
    let live = true;
    let timer = null;
    const tick = async () => {
      if (!document.hidden) await load();
      const busy = latest.current?.projects?.some((p) => HOST_BUSY.includes(p.state) || ['queued', 'running'].includes(p.pending?.status));
      if (live) timer = setTimeout(tick, busy ? 2000 : 10000);
    };
    void tick();
    const off = api.onChanged?.(() => { if (live) void load(); });
    return () => { live = false; clearTimeout(timer); off?.(); };
  }, [api, load]);

  const act = async (p, action) => {
    const id = rowId(p);
    setWorking(id);
    setFailed((f) => ({ ...f, [id]: '' }));
    try {
      await api.request(p.project, action, null, p.shared);
      notify?.(`${action === 'start' ? 'Starting' : 'Stopping'} ${projectLabel(p, known)}.`);
      await load();
    } catch (e) { setFailed((f) => ({ ...f, [id]: message(e) })); } finally { setWorking(''); }
  };

  const known = [...projects, ...shared];
  const listed = visibleProjects(data?.projects ?? []);
  const capacity = data?.capacity ?? null;
  const rows = capacityRows(capacity);
  return <div className="accounts-page hosting-page">
    <div className="accounts-heading">
      <h1>Hosting</h1>
      <div className="hosting-page-actions">
        {onBack && <button type="button" className="button" onClick={onBack}>Back</button>}
        <button type="button" className="button" disabled={loading} onClick={() => void load()}><Icon name="refresh" size={14}/> Refresh</button>
      </div>
    </div>
    {signedOut ? <p className="hosting-note">Sign in to Orqestra to see your hosted projects.</p> : <>
      {error && <div className="hosting-error" role="alert">{error} <button type="button" className="preview-select" onClick={() => void load()}>Try again</button></div>}
      {!data && !error && <p className="hosting-note" role="status">Loading…</p>}
      {data && <>
        <section className="hosting-capacity" aria-label="Hosting capacity">
          {rows ? rows.map((r) => <div key={r.id} className="hosting-capacity-item">
            <strong>{r.label}</strong><span>{r.total}</span><span>{r.yours}</span>
            {r.limit && <small role="status">{r.limit}</small>}
          </div>) : <p className="hosting-note">Capacity is not available from the server right now.</p>}
          <p className="hosting-note">Paused and stopped projects do not take a server app place.</p>
        </section>
        {listed.length === 0 ? <p className="hosting-note">You have no hosted projects yet. Open a project’s preview and press Deploy.</p> : <ul className="hosting-list">
          {sortProjects(listed, known).map((p) => {
            const name = projectLabel(p, known);
            const detail = projectDetail(p, known);
            const status = overviewStatus(p);
            const controls = overviewControls(p);
            const refused = requestProblem(p);
            const problems = [...new Set([failed[rowId(p)], refused, (p.state === 'failed' || p.state === 'running') && p.lastError].filter(Boolean).map(plainProblem))];
            const room = problems.map((x) => capacityNote(x, capacity)).find(Boolean);
            const waiting = ['queued', 'running'].includes(p.pending?.status);
            return <li key={rowId(p)}>
              <span className={`status-dot ${status.id === 'running' ? 'status-dot-live' : ''}`} />
              <div className="hosting-list-main">
                <strong>{name}</strong>
                <small>{[detail, p.kind === 'files' ? 'Static site' : p.kind === 'container' ? 'Server app' : null, p.version != null ? `version ${p.version}` : null, p.owned === false ? 'Shared with you' : null].filter(Boolean).join(' · ')}</small>
                {waiting && <small>{p.pending.status === 'queued' ? 'Waiting for the hosting worker' : `${p.pending.action} in progress`}</small>}
                {p.confirmed === false && p.state !== 'not_deployed' && <small>Status not confirmed by the server</small>}
                {problems.map((x) => <small key={x} className="hosting-error">{x}</small>)}
                {room && <small role="status">{room}</small>}
              </div>
              <span className={`hosting-stage hosting-state-${status.id}`}>{status.label}</span>
              <span className="hosting-list-actions">
                {controls.start && <button type="button" className="preview-select" disabled={working === rowId(p)} aria-label={`Start ${name}`} onClick={() => act(p, 'start')}>Start</button>}
                {controls.stop && <button type="button" className="preview-select" disabled={working === rowId(p)} aria-label={`Stop ${name}`} onClick={() => act(p, 'stop')}>Stop</button>}
              </span>
            </li>;
          })}
        </ul>}
      </>}
    </>}
  </div>;
}
