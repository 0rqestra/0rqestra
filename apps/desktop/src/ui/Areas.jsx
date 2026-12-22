import React, { useState } from 'react';
import { ApplyIncoming } from './ApplyIncoming.jsx';
import { canBringIn } from './apply-ui.mjs';
import { ShareButton, ShareDialog } from './ShareArea.jsx';
import { disabledReason, entryLine, newestShares } from './share-ui.mjs';
import { PAUSE_HELP, pauseState } from './incoming-ui.mjs';
import { SOURCE_TEXT, STATUS_LABELS, approvable, areaRows, canEditNotes, canSplit, draftOf, notesPatch, removeArea, renameArea } from './areas-ui.mjs';

// One mark: a shape and words, with the details on hover and for assistive technology.
function Marks({ marks }) {
  return (
    <div className="area-marks">
      {marks.map((m) => <span key={m.kind} className={`area-mark is-${m.kind}`} title={m.title} tabIndex={0}><i aria-hidden="true"/><span>{m.text}</span></span>)}
    </div>
  );
}

// Notes an editor keeps for the whole team: status, "needs help", the hand-off and the interface the area offers.
// Everything here is visible to everyone in the project, so it says so.
function Editor({ record, project, onView, notify }) {
  const [draft, setDraft] = useState(() => draftOf(record));
  const [decision, setDecision] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (patch) => {
    if (!patch) return;
    setBusy(true);
    try {
      const r = await window.orqestra.teams.areaNotes(project.id, record.key, record.version, patch);
      if (r?.view) onView?.(r.view);
      if (r?.status === 'stale') notify?.('Someone changed this area first. Your change was not saved; the latest version is shown.');
      else if (r?.status === 'not_found') notify?.('This area no longer exists.');
      else setDecision('');
    } catch (error) {
      notify?.(String(error?.message || error).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
    } finally {
      setBusy(false);
    }
  };
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  return (
    <div className="area-editor">
      <p className="team-muted">Everyone in this project can read these notes. Do not write passwords, keys or private details.</p>
      <label>Status <select value={draft.status} onChange={(e) => set({ status: e.target.value })}>{Object.entries(STATUS_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label><input type="checkbox" checked={draft.needsHelp} onChange={(e) => set({ needsHelp: e.target.checked })}/> Needs help</label>
      {draft.needsHelp && <input type="text" maxLength={160} aria-label="What help is needed" placeholder="What help is needed?" value={draft.reason} onChange={(e) => set({ reason: e.target.value })}/>}
      <label>Hand-off note{record.handoffByName ? ` (last by ${record.handoffByName})` : ''}<textarea rows={3} maxLength={1000} placeholder="Where things stand, so the next person can pick up." value={draft.handoff} onChange={(e) => set({ handoff: e.target.value })}/></label>
      <label>What this area offers others<textarea rows={2} maxLength={600} placeholder="Optional. Teams that depend on this area are told when it changes." value={draft.interfaceText} onChange={(e) => set({ interfaceText: e.target.value })}/></label>
      <button className="secondary-button" disabled={busy || !notesPatch(record, draft)} onClick={() => send(notesPatch(record, draft))}>Save notes</button>
      <strong>Key decisions</strong>
      <ul className="area-decisions">
        {record.decisions.map((d) => <li key={d.id}>{d.text} <small>{d.by}</small> <button className="icon-button" aria-label={`Remove decision: ${d.text}`} disabled={busy} onClick={() => send({ removeDecision: d.id })}>×</button></li>)}
      </ul>
      <div className="area-actions"><input type="text" maxLength={300} aria-label="New decision" placeholder="Add a decision" value={decision} onChange={(e) => setDecision(e.target.value)}/><button className="secondary-button" disabled={busy || !decision.trim()} onClick={() => send({ addDecision: decision })}>Add</button></div>
    </div>
  );
}

// The owner's suggestion flow: rules over the folders first, the Manager's model only when asked or when the folders show no
// split. Nothing is saved until the owner approves; the goal sentence stays on this computer.
function Suggest({ project, manager, onView, notify, onClose }) {
  const [goal, setGoal] = useState('');
  const [result, setResult] = useState(null);
  const [areas, setAreas] = useState([]);
  const [busy, setBusy] = useState(false);
  const run = async (better) => {
    setBusy(true);
    try {
      const r = await window.orqestra.teams.areaPropose(project.link.localProjectId, goal, better, manager?.provider && manager.provider !== 'none' ? manager.provider : null, manager?.model || null);
      setResult(r);
      setAreas(r.areas);
    } catch (error) {
      notify?.(String(error?.message || error).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
    } finally {
      setBusy(false);
    }
  };
  const approve = async () => {
    setBusy(true);
    try {
      const v = await window.orqestra.teams.areaApprove(project.id, areas);
      if (v) onView?.(v);
      notify?.('Areas saved. Everyone in the project can see them.');
      onClose();
    } catch (error) {
      notify?.(String(error?.message || error).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="area-editor" role="group" aria-label="Suggest areas">
      <label>One sentence about the goal of this project<input type="text" maxLength={300} value={goal} placeholder="For example: a short documentary about local bakeries" onChange={(e) => setGoal(e.target.value)}/></label>
      <div className="area-actions"><button className="secondary-button" disabled={busy} onClick={() => run(false)}>{result ? 'Suggest again' : 'Suggest areas'}</button>{result && <button className="secondary-button" disabled={busy || !goal.trim()} title={goal.trim() ? '' : 'Write the goal first'} onClick={() => run(true)}>Suggest better</button>}<button className="secondary-button" onClick={onClose}>Cancel</button></div>
      {result?.message && <p className="team-muted" role="status">{result.message}</p>}
      {result && SOURCE_TEXT[result.source] && <p className="team-muted">{SOURCE_TEXT[result.source]} Nothing is shared until you approve.</p>}
      {areas.length > 0 && <ul className="area-decisions">{areas.map((a) => <li key={a.key}><input type="text" maxLength={60} aria-label={`Name of the area for ${a.folders?.join(', ') || 'no folders yet'}`} value={a.name} onChange={(e) => setAreas((list) => renameArea(list, a.key, e.target.value))}/> <small>{a.folders?.length ? a.folders.join(', ') : 'no folders yet'}</small> <button className="icon-button" aria-label={`Remove ${a.name}`} onClick={() => setAreas((list) => removeArea(list, a.key))}>×</button></li>)}</ul>}
      {areas.length > 0 && <button className="secondary-button" disabled={busy || !approvable(areas)} onClick={approve}>Approve and save</button>}
    </div>
  );
}

// "What changed": the newest Shares in the project, as teammates and you made them. It updates by itself when a Share is announced.
function ShareFeed({ project, rows, onBring }) {
  const list = newestShares(project.shares);
  if (!list.length) return null;
  return (
    <section aria-label="What changed">
      <h4>What changed</h4>
      <ul className="share-feed" aria-live="polite">
        {list.map((s) => {
          const record = rows.find((r) => r.record.key === s.areaKey)?.record;
          const e = entryLine(s, record?.name);
          return (
            <li key={s.id} className="area-row">
              <strong>{e.headline}</strong> <small>{e.when}</small>
              {e.note && <div>“{e.note}”</div>}
              {e.counts && <div className="area-purpose">{e.counts}</div>}
              {e.via && <div className="area-purpose">{e.via}</div>}
              {e.files.length > 0 && <div className="area-purpose">{e.files.slice(0, 8).join(', ')}{e.files.length > 8 ? ` and ${e.files.length - 8} more` : ''}</div>}
              {record && (s.transport === 'cloud' || (s.transport === 'github' && s.ref)) && canBringIn(project, record) && <button className="secondary-button" onClick={() => onBring(s.transport === 'github' ? { ...record, shareId: s.id } : record)}>Bring into my folder</button>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// "Pause incoming": this person's own switch (per computer, account and project). The news about teammates' new Shares and the Live view's list and
// preview wait until "Catch up". It does not stop files from being synced. Nobody else sees it.
function PauseBox({ project, rows, notify, onView }) {
  const [busy, setBusy] = useState(false);
  const names = Object.fromEntries(rows.map((r) => [r.record.key, r.record.name]));
  const s = pauseState(project.incoming, names);
  const toggle = async () => {
    setBusy(true);
    try {
      const v = await window.orqestra.teams.incomingPause(project.id, !s.paused);
      if (v) onView?.(v);
    } catch (error) {
      notify?.(String(error?.message || error).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="area-row" role="group" aria-label="Pause incoming">
      <div className="area-head">
        <span className="area-name">{s.paused ? 'Paused' : 'Testing something?'}</span>
        <div className="area-actions"><button className="secondary-button" aria-pressed={s.paused} disabled={busy} onClick={toggle}>{s.button}</button></div>
      </div>
      {!s.paused && <div className="area-purpose">{PAUSE_HELP}</div>}
      {s.paused && <div role="status" aria-live="polite">{s.lines.map((l) => <div key={l} className="area-purpose">{l}</div>)}</div>}
      {s.paused && s.files.length > 0 && <div className="area-purpose">{s.files.slice(0, 8).join(', ')}{s.files.length > 8 ? ` and ${s.files.length - 8} more` : ''}</div>}
    </div>
  );
}

// The Areas list in the Team Bridge. Dots are derived from runs, claims and reservations that already exist; they are a soft
// signal and never block anything. "Focus here" only changes what this computer's Manager is told.
export function AreasSection({ team, project, focus, manager, onView, notify }) {
  const { rows, whole, other } = areaRows(project);
  const [open, setOpen] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  const [bringing, setBringing] = useState(null);
  const [sharing, setSharing] = useState(null);
  const [running, setRunning] = useState(false);
  const split = canSplit(team, project) && Boolean(project.link?.localProjectId);
  if (!rows.length && !split) return null;
  const editable = canEditNotes(team);
  const local = project.link?.localProjectId;
  const setFocus = async (key) => {
    try {
      const v = await window.orqestra.teams.areaFocus(local, key);
      if (v) onView?.(v);
    } catch (error) {
      notify?.(String(error?.message || error));
    }
  };
  return (
    <section aria-label="Areas">
      <h3>Areas</h3>
      {split && !suggesting && <button className="secondary-button" onClick={() => setSuggesting(true)}>{rows.length ? 'Suggest a new split' : 'Suggest areas'}</button>}
      {suggesting && <Suggest project={project} manager={manager} onView={onView} notify={notify} onClose={() => setSuggesting(false)}/>}
      {!rows.length && !suggesting && <p className="team-muted">Areas split a project into parts, so teammates can see what is free. They are optional.</p>}
      {sharing && <ShareDialog project={project} area={sharing.area} withNote={sharing.withNote} notify={notify} onRunning={setRunning} onClose={() => setSharing(null)}/>}
      {bringing && <ApplyIncoming project={project} area={bringing} notify={notify} onClose={() => setBringing(null)}/>}
      {rows.length > 0 && <PauseBox project={project} rows={rows} notify={notify} onView={onView}/>}
      <ul className="areas-list">
        {rows.map(({ record, marks }) => (
          <li key={record.key} className="area-row">
            <div className="area-head">
              <span className="area-name">{record.name}</span>
              <span className="area-status">{STATUS_LABELS[record.status]}</span>
              <div className="area-actions">
                {local && <button className="secondary-button" aria-pressed={focus === record.key} onClick={() => setFocus(focus === record.key ? null : record.key)}>{focus === record.key ? 'Focused here' : 'Focus here'}</button>}
                <ShareButton area={record} reason={disabledReason({ project, team, record, running })} onChoose={(withNote) => setSharing({ area: record, withNote })}/>
                {canBringIn(project, record) && <button className="secondary-button" onClick={() => setBringing(record)}>Bring into my folder</button>}
                {editable && <button className="secondary-button" aria-expanded={open === record.key} onClick={() => setOpen(open === record.key ? null : record.key)}>Notes</button>}
              </div>
            </div>
            {record.purpose && <div className="area-purpose">{record.purpose}</div>}
            <Marks marks={marks}/>
            {record.handoffText && open !== record.key && <div className="area-purpose">Hand-off: {record.handoffText}</div>}
            {open === record.key && <Editor key={record.version} record={record} project={project} onView={onView} notify={notify}/>}
          </li>
        ))}
        {whole && <li className="area-row"><span className="area-name">Whole project</span><Marks marks={whole.marks}/></li>}
        {other && <li className="area-row"><span className="area-name">Other files</span><Marks marks={other.marks}/></li>}
      </ul>
      <ShareFeed project={project} rows={rows} onBring={setBringing}/>
    </section>
  );
}
