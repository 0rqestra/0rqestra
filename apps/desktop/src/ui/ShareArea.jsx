import React, { useEffect, useRef, useState } from 'react';
import { NOTE_MAX, gateSummary, introText, outcomeLines, planSummary, sendState } from './share-ui.mjs';

const clean = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

// What would be shared, shown before anything is sent. The person clicks the button at the bottom to share exactly this plan; nothing is sent before that,
// and the window cannot send a plan of its own: only one the main process made. A person presses every button here, never an agent.
export function ShareDialog({ project, area, withNote, onClose, onRunning, notify }) {
  const [prepared, setPrepared] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(true);
  const [outcome, setOutcome] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    let live = true;
    window.orqestra.teams.sharePlan(project.id, area.key)
      .then((p) => { if (live) { setPrepared(p); setBusy(false); } })
      .catch((error) => { if (live) { notify?.(clean(error)); onClose(); } });
    return () => { live = false; };
  }, [project.id, area.key]);
  useEffect(() => { box.current?.focus(); }, [prepared, outcome]);
  const plan = prepared?.plan;
  const sum = plan ? planSummary(plan, prepared?.receives) : null;
  const gate = gateSummary(prepared?.gate);
  const state = sendState({ plan, note, busy, gate: prepared?.gate });
  const send = async () => {
    setBusy(true);
    onRunning?.(true);
    try {
      setOutcome(await window.orqestra.teams.shareSend(prepared.id, withNote ? note : ''));
    } catch (error) {
      notify?.(clean(error));
    } finally {
      setBusy(false);
      onRunning?.(false);
    }
  };
  return (
    <div className="apply-backdrop">
      <div className="apply-dialog" role="dialog" aria-modal="true" aria-label={`Share ${area.name}`} tabIndex={-1} ref={box} onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose(); }}>
        <h3>Share “{area.name}”</h3>
        {outcome ? (
          <>
            <div role="status" aria-live="polite">{outcomeLines(outcome).map((l) => <p key={l}>{l}</p>)}</div>
            <button className="secondary-button" onClick={onClose}>Close</button>
          </>
        ) : (
          <>
            {prepared && <p className="team-muted">{introText(prepared.receives)}</p>}
            {busy && !plan && <p role="status">Looking at what changed…</p>}
            {sum && sum.lines.map((l) => <p key={l} role="status">{l}</p>)}
            {sum?.blocked && <p role="alert">{sum.blocked}</p>}
            {sum?.warnings.length > 0 && <ul className="share-held" aria-label="Warnings">{sum.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
            {gate && (
              <div className="share-held" aria-label="Not verified">
                <strong role="status">{gate.line}</strong>
                <ul>{gate.items.map((i) => <li key={i}>{i}</li>)}{gate.more > 0 && <li>and {gate.more} more</li>}</ul>
                <small>{gate.help}</small>
              </div>
            )}
            {sum?.files.length > 0 && <ul className="share-files" aria-label="Files to share">{sum.files.slice(0, 50).map((f) => <li key={f}>{f}</li>)}{sum.files.length > 50 && <li>and {sum.files.length - 50} more</li>}</ul>}
            {sum && (sum.held.length > 0 || sum.tooLarge.length > 0 || sum.clashes.length > 0) && (
              <div className="share-held" aria-label="Not shared">
                <strong>Not shared</strong>
                <ul>
                  {sum.held.map((h) => <li key={h.path}>{h.path}: {h.why}</li>)}
                  {sum.tooLarge.map((h) => <li key={h.path}>{h.path}: {h.why}</li>)}
                  {sum.clashes.map((c) => <li key={c}>{c}: changed by someone else in the live copy; it is left as it is.</li>)}
                </ul>
              </div>
            )}
            {withNote && <label>Note for your teammates (optional)<input type="text" maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby="share-note-count"/><small id="share-note-count">{note.length} of {NOTE_MAX}</small></label>}
            <div className="area-actions">
              <button className="secondary-button" disabled={state.disabled} onClick={send}>{state.label}</button>
              <button className="secondary-button" disabled={busy && Boolean(plan)} onClick={onClose}>Cancel</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// The Share button of one area, with its small menu. Off, with the reason written next to it, when Share cannot be used.
export function ShareButton({ area, reason, onChoose }) {
  const [open, setOpen] = useState(false);
  const first = useRef(null);
  useEffect(() => { if (open) first.current?.focus(); }, [open]);
  const id = `share-why-${area.key}`;
  if (reason) return <><button className="secondary-button" aria-disabled="true" aria-describedby={id} onClick={(e) => e.preventDefault()}>Share</button><span id={id} className="area-purpose">{reason}</span></>;
  const pick = (withNote) => { setOpen(false); onChoose(withNote); };
  return (
    <span className="share-menu" onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
      <button className="secondary-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>Share</button>
      {open && (
        <span role="menu" aria-label={`Share ${area.name}`} className="share-items">
          <button role="menuitem" className="secondary-button" ref={first} onClick={() => pick(false)}>Share {area.name} now</button>
          <button role="menuitem" className="secondary-button" onClick={() => pick(true)}>Share with a note…</button>
        </span>
      )}
    </span>
  );
}
