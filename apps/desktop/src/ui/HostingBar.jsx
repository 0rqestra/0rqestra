import React, { useCallback, useEffect, useRef, useState } from 'react';
import { HOST_ACCESS_LABEL, HOST_BUSY, hostAddress, hostControls, hostLine, hostLogLines, shareChoices } from './hosting-ui.mjs';
import { askConfirm } from './Confirm.jsx';

// A project that Orqestra hosts (main/hosting): one row under the preview's header with its state, its address and the controls
// that make sense right now. The window only asks; the hosting worker does the work and reports back. Hidden when nobody is signed in
// or the app has no hosting (the web app, Dev). Local / Remote switches the row off when the project is shown from this computer.

const message = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const LINK_TIMES = [[60, '1 hour'], [1440, '24 hours'], [10080, '7 days']];
const where_key = (projectId) => `orqestra.hosting.where.${projectId}`;

// `shared`: for a shared app node, the project and the node's key; its hosting then belongs to the project, and any editor may control it.
export function HostingBar({ projectId, Icon, notify, shared = null, canEdit = true }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.hosting : null;
  const [ok, setOk] = useState(false);
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [share, setShare] = useState(false);
  const [showLog, setShowLog] = useState(false);
  // Secrets: the names are listed, a value is typed here once and cleared at once; nothing here ever holds a value that was saved.
  const [secretsOpen, setSecretsOpen] = useState(false);
  const [secretNames, setSecretNames] = useState([]);
  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [minutes, setMinutes] = useState(1440);
  const [where, setWhere] = useState(() => (typeof localStorage !== 'undefined' && localStorage.getItem(where_key(projectId))) === 'local' ? 'local' : 'remote');
  const latest = useRef(null);
  const say = (text) => (notify ? notify(text) : undefined);

  const load = useCallback(async () => {
    try {
      const v = await api.view(projectId);
      latest.current = v;
      setView(v);
      setError('');
    } catch (e) {
      setError(message(e));
    }
  }, [api, projectId]);

  // Looks every few seconds while something is going on, and every now and then otherwise.
  useEffect(() => {
    if (!api || !projectId) return undefined;
    let live = true;
    let timer = null;
    const tick = async () => {
      await load();
      const v = latest.current;
      const busy = v && (HOST_BUSY.includes(v.state) || ['queued', 'running'].includes(v.pending?.status));
      if (live) timer = setTimeout(tick, busy ? 2000 : 10000);
    };
    api.available().then((a) => { if (live) { setOk(Boolean(a)); if (a) tick(); } }, () => {});
    // A change in the shared project (a member deployed, the worker reported a new state) shows at once, not at the next look.
    const off = api.onChanged?.((m) => { if (live && (!shared || m?.sharedProjectId === shared.sharedProjectId)) void load(); });
    return () => { live = false; clearTimeout(timer); off?.(); };
  }, [api, projectId, shared?.sharedProjectId, load]);

  if (!api || !projectId || !ok) return null;

  const switchWhere = (next) => { setWhere(next); try { localStorage.setItem(where_key(projectId), next); } catch { /* the choice is only a convenience */ } };
  const controls = hostControls(view, { where, canEdit });
  const address = hostAddress(view, view?.url);
  const run = async (action, text) => {
    setWorking(true);
    try {
      await api.request(projectId, action, null, shared);
      say(text);
      await load();
    } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const copyLink = async () => {
    setWorking(true);
    try {
      const { url, minutes: m } = await api.link(projectId, minutes);
      await navigator.clipboard.writeText(url);
      say(`Link copied. It works for ${LINK_TIMES.find(([x]) => x === m)?.[1] ?? `${m} minutes`}, or until you revoke it.`);
    } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const open = async () => { setWorking(true); try { await api.open(projectId); } catch (e) { setError(message(e)); } finally { setWorking(false); } };
  const setAccess = async (choice) => {
    if (choice.id === view?.access) return;
    if (choice.confirm && !(await askConfirm('Make this project public?\n\nAnyone who has its address can open it, without signing in. Only do this for something you are happy to show to everyone.', { confirm: 'Make public', danger: true }))) return;
    setWorking(true);
    try { await api.access(projectId, choice.id); await load(); } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const revoke = async () => {
    if (!(await askConfirm('Revoke every link to this project?\n\nPeople who opened it with a link are shut out within seconds.', { confirm: 'Revoke links', danger: true }))) return;
    setWorking(true);
    try { const n = await api.revoke(projectId); say(n ? `${n} link${n === 1 ? '' : 's'} revoked.` : 'There were no open links.'); await load(); } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const rollback = async () => {
    if (await askConfirm('Go back to the previous version?\n\nThe current version stops serving when the earlier one answers.', { confirm: 'Go back' })) await run('rollback', 'Going back to the previous version.');
  };

  const loadSecrets = async () => { try { setSecretNames(await api.secrets(projectId, shared)); setError(''); } catch (e) { setError(message(e)); } };
  const toggleSecrets = () => { const next = !secretsOpen; setSecretsOpen(next); if (next) void loadSecrets(); else { setSecretValue(''); } };
  const saveSecret = async (event) => {
    event.preventDefault();
    const name = secretName.trim();
    const value = secretValue;
    setSecretValue('');
    if (!name || !value) return;
    setWorking(true);
    try { await api.setSecret(projectId, name, value, shared); setSecretName(''); say(`${name} saved. It reaches the project the next time it starts.`); await loadSecrets(); } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const removeSecret = async (name) => {
    if (!(await askConfirm(`Remove ${name}?\n\nThe project stops getting it the next time it starts.`, { confirm: 'Remove', danger: true }))) return;
    setWorking(true);
    try { await api.deleteSecret(projectId, name, shared); await loadSecrets(); } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  const lines = hostLogLines(view?.log);
  const waiting = view?.pending && (view.pending.status === 'queued' || view.pending.status === 'running');
  return <div className="hosting-bar" aria-label="Hosting">
    <div className="hosting-row">
      <span className={`status-dot ${view?.state === 'running' ? 'status-dot-live' : ''}`} />
      <strong>{view ? hostLine(view) : 'Hosting…'}</strong>
      {waiting && <span className="hosting-note">{view.pending.status === 'queued' ? 'Waiting for the hosting worker' : `${view.pending.action} in progress`}</span>}
      {address && where === 'remote' && <code title={address}>{address.replace(/^https:\/\//, '').replace(/\/$/, '')}</code>}
      <span className="hosting-spacer" />
      <div className="preview-devices" role="group" aria-label="Where it runs">
        {[['local', 'Local'], ['remote', 'Remote']].map(([id, label]) => <button key={id} type="button" className={`preview-select ${where === id ? 'is-active' : ''}`} aria-pressed={where === id} onClick={() => switchWhere(id)}>{label}</button>)}
      </div>
      {where === 'remote' && <>
        {controls.run && <button type="button" className="preview-select" disabled={working} onClick={() => run('start', 'Starting.')}>Run</button>}
        {controls.stop && <button type="button" className="preview-select" disabled={working} onClick={() => run('stop', 'Stopping.')}>Stop</button>}
        {controls.restart && <button type="button" className="preview-select" disabled={working} onClick={() => run('restart', 'Restarting.')}>Restart</button>}
        {controls.deploy && <button type="button" className="preview-select" disabled={working} title="Put the project's current files on Orqestra's servers" onClick={() => run('deploy', 'Deploy requested.')}>Deploy</button>}
        {controls.rollback && <button type="button" className="preview-select" disabled={working} onClick={rollback}>Previous version</button>}
        {canEdit && (shared || view?.owned !== false) && <button type="button" className={`preview-select ${secretsOpen ? 'is-active' : ''}`} aria-expanded={secretsOpen} title="Environment variables the project needs and must not keep in its files" onClick={toggleSecrets}>Secrets</button>}
        {controls.share && <button type="button" className={`preview-select ${share ? 'is-active' : ''}`} aria-expanded={share} onClick={() => setShare(!share)}>Share</button>}
        {controls.copyLink && <button type="button" className="icon-button" disabled={working} title="Copy a link anyone can open" aria-label="Copy link" onClick={copyLink}><Icon name="link" size={15} /></button>}
        {controls.open && <button type="button" className="icon-button" disabled={working} title="Open in your browser" aria-label="Open in your browser" onClick={open}><Icon name="globe" size={15} /></button>}
        {lines.length > 0 && <button type="button" className={`preview-select ${showLog ? 'is-active' : ''}`} aria-pressed={showLog} onClick={() => setShowLog(!showLog)}>Log</button>}
      </>}
    </div>
    {error && <div className="hosting-error" role="alert">{error}</div>}
    {where === 'remote' && share && controls.share && <div className="hosting-share">
      <div className="preview-devices" role="group" aria-label="Who can open it">
        {shareChoices(view?.access).filter((c) => c.id !== 'shared').map((c) => <button key={c.id} type="button" className={`preview-select ${c.current ? 'is-active' : ''}`} aria-pressed={c.current} disabled={working} onClick={() => setAccess(c)}>{c.label}</button>)}
      </div>
      <label className="hosting-note">Link lasts <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{LINK_TIMES.map(([m, t]) => <option key={m} value={m}>{t}</option>)}</select></label>
      <button type="button" className="preview-select" disabled={working} onClick={copyLink}>Copy link</button>
      <button type="button" className="preview-select" disabled={working} onClick={revoke}>Revoke links</button>
    </div>}
    {where === 'remote' && secretsOpen && <div className="hosting-share hosting-secrets">
      <span className="hosting-note">Stored encrypted. A value is never shown again: save the same name to replace it.</span>
      {secretNames.map((s) => <span key={s.name} className="hosting-secret"><code>{s.name}</code><button type="button" className="preview-select" disabled={working} aria-label={`Remove ${s.name}`} onClick={() => removeSecret(s.name)}>Remove</button></span>)}
      {secretNames.length === 0 && <span className="hosting-note">No secrets yet.</span>}
      <form onSubmit={saveSecret} autoComplete="off">
        <input aria-label="Secret name" placeholder="NAME_LIKE_THIS" value={secretName} maxLength={64} spellCheck={false} onChange={(e) => setSecretName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))} />
        <input aria-label="Secret value" type="password" placeholder="Value" value={secretValue} autoComplete="new-password" spellCheck={false} onChange={(e) => setSecretValue(e.target.value)} />
        <button type="submit" className="preview-select" disabled={working || !secretName || !secretValue}>Save</button>
      </form>
    </div>}
    {where === 'remote' && showLog && lines.length > 0 && <pre className="hosting-log">{lines.join('\n')}</pre>}
  </div>;
}
