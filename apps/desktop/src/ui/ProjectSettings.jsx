import React, { useEffect, useRef, useState } from 'react';
import { askConfirm } from './Confirm.jsx';
import { displayName } from './teams-ui.mjs';
import { KEPT, ROLE_TEXT, UNDERSTAND, canLeave, consequences, deletable, deletionLine, incomingOffers, nameMatches, offerFor, ownsProject, possibleOwners, roleIn, shownDeletions } from './project-lifecycle.mjs';

// Project settings: who has it, handing it over (the owner), leaving it (everyone else), and the Danger Zone with Delete Project (the owner).
// Deleting takes three separate steps, each of which the database checks (main/teams/project-lifecycle.ts); leaving never touches the deletion.

const message = (e) => String(e?.message || e || 'That did not work.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const teamsApi = () => (typeof window !== 'undefined' ? window.orqestra?.teams : null);

export function ProjectSettings({ project, link, view, Icon, onView, notify, onAccess, onLeave, onDelete, onClose }) {
  const api = teamsApi();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [chosen, setChosen] = useState('');
  const run = async (fn, done) => {
    setPending(true);
    setError('');
    try { const v = await fn(); if (v?.status) onView(v); if (done) notify?.(done); } catch (e) { setError(message(e)); } finally { setPending(false); }
  };
  const owners = possibleOwners(link);
  const sent = offerFor(view, link, 'outgoing');
  const got = offerFor(view, link, 'incoming');
  const others = (link?.team.projects || []).filter((p) => p.id !== link.project.id).map((p) => p.name);
  const next = owners.find((m) => m.userId === chosen);
  const target = deletable(project, link);
  const canDelete = Boolean(target && view?.status === 'signed_in' && api?.deletionBegin);
  const offer = async () => {
    const who = displayName(next.name);
    if (!await askConfirm(`Offer this project to ${who}?\n\nNothing changes until ${who} accepts. Then they own it and you become an editor, who can no longer delete it.`, { confirm: 'Send offer' })) return;
    await run(() => api.offerOwnership(link.team.id, next.userId), `${who} has been asked to take over the project.`);
    setChosen('');
  };
  return (
    <div className="project-settings">
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="settings" size={21}/></span><button className="icon-button" type="button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">Project Settings</h2>
      <p className="dialog-description">{project.name} · {ROLE_TEXT[roleIn(link)]}</p>

      <section className="settings-block" aria-labelledby="ps-access">
        <div><h3 id="ps-access">Access</h3><p>{link ? `${(link.team.members || []).length === 1 ? '1 person has' : `${(link.team.members || []).length} people have`} this project.` : 'Invite friends and choose what they can do.'}</p></div>
        <button type="button" className="button" onClick={onAccess}>Access…</button>
      </section>

      {link && ownsProject(link) && <section className="settings-block" aria-labelledby="ps-transfer">
        <div><h3 id="ps-transfer">Transfer Ownership</h3>
          {sent ? <p>Waiting for {displayName(sent.username)} to accept. You own the project until then.</p>
            : owners.length ? <p>The new owner has to accept. You become an editor and can then leave the project.</p>
              : <p>Give someone editor access first. Only an editor can take over the project.</p>}
          {others.length > 0 && <p>The same people also share {others.join(', ')}: ownership covers {others.length === 1 ? 'that project' : 'those projects'} too.</p>}
        </div>
        {sent ? <button type="button" className="button" disabled={pending} onClick={() => run(() => api.cancelOwnershipOffer(link.team.id), 'The offer was taken back.')}>Take back the offer</button>
          : owners.length > 0 && <div className="settings-choice">
            <select aria-label="New owner" value={chosen} disabled={pending} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Choose an editor</option>
              {owners.map((m) => <option key={m.userId} value={m.userId}>{displayName(m.name)}</option>)}
            </select>
            <button type="button" className="button" disabled={pending || !next} onClick={offer}>Transfer…</button>
          </div>}
      </section>}

      {got && <section className="settings-block" aria-labelledby="ps-offer">
        <div><h3 id="ps-offer">You are offered this project</h3><p>{displayName(got.username)} wants you to take over as its owner.</p></div>
        <OfferButtons offer={got} disabled={pending} run={run}/>
      </section>}

      {canLeave(link) && <section className="settings-block" aria-labelledby="ps-leave">
        <div><h3 id="ps-leave">Leave Project</h3><p>You lose access. The project goes on for everyone else, and the files on your computer stay.</p></div>
        <button type="button" className="button danger-button" onClick={onLeave}>Leave Project…</button>
      </section>}

      {ownsProject(link) && target && <section className="settings-block settings-danger" aria-labelledby="ps-danger">
        <div><h3 id="ps-danger">Danger Zone</h3><p>{canDelete ? 'Deleting the project removes it, its hosting and its cloud data for every member. It cannot be undone.' : 'Sign in to Orqestra to delete the project’s cloud data and hosting.'}</p></div>
        <button type="button" className="button danger-button" disabled={!canDelete} onClick={() => onDelete(target)}>Delete Project…</button>
      </section>}

      {error && <div className="setup-error" role="alert"><span>{error}</span></div>}
    </div>
  );
}

function OfferButtons({ offer, disabled, run }) {
  const api = teamsApi();
  return <div className="settings-choice">
    <button type="button" className="button primary-button" disabled={disabled} onClick={() => run(() => api.answerOwnership(offer.teamId, true), 'You own the project now.')}>Accept</button>
    <button type="button" className="button" disabled={disabled} onClick={() => run(() => api.answerOwnership(offer.teamId, false))}>Decline</button>
  </div>;
}

// The three steps. The confirmation is opened when the first Continue is pressed, and given up when the dialog closes before the end, however it closes.
export function DeleteProjectDialog({ project, target, running, Icon, onStop, onDeleted, onClose }) {
  const api = teamsApi();
  const [step, setStep] = useState(1);
  const [start, setStart] = useState(null);
  const [understood, setUnderstood] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = useRef(null);
  const gone = useRef(false);
  const giveUp = () => { const s = open.current; open.current = null; if (s) void api.deletionCancel(s).catch(() => {}); };
  useEffect(() => { gone.current = false; return () => { gone.current = true; giveUp(); }; }, []);
  const act = async (fn) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await fn(); } catch (e) {
      const text = message(e);
      setError(text);
      // The confirmation is no good any more: back to the beginning, with nothing carried over.
      if (/Start again/.test(text)) { giveUp(); setStart(null); setUnderstood(false); setTyped(''); setStep(1); }
    } finally { setBusy(false); }
  };
  const begin = () => act(async () => {
    const s = await api.deletionBegin(target.kind, target.project, target.name);
    open.current = s.session;
    if (gone.current) return giveUp();
    setStart(s);
    setStep(2);
    return undefined;
  });
  // Back from the last step opens a new confirmation, so that the box is ticked anew.
  const back = () => { giveUp(); setStart(null); setUnderstood(false); setTyped(''); setError(''); setStep(1); };
  const acknowledge = () => act(async () => { await api.deletionAcknowledge(start.session); setStep(3); });
  const confirm = () => act(async () => {
    await onStop();
    const r = await api.deletionConfirm(start.session, typed);
    open.current = null;
    await onDeleted(r);
  });
  const matches = nameMatches(typed, start?.name);
  const shared = target.kind === 'shared';
  return (
    <form className="project-delete" onSubmit={(e) => { e.preventDefault(); if (step === 1) void begin(); else if (step === 2 && understood) void acknowledge(); else if (step === 3 && matches) void confirm(); }}>
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="folder" size={21}/></span><small className="delete-step">Step {step} of 3</small><button className="icon-button" type="button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></div>
      {step === 1 && <>
        <h2 id="dialog-title">Delete this project permanently?</h2>
        <p className="dialog-description">{shared ? `“${project.name}” will disappear for every member, not only for you. They lose access at once, also those who are offline now.` : `“${project.name}” will disappear from Orqestra, with its hosting and cloud data.`} This cannot be undone.</p>
        {running && <p className="dialog-description">Your agents are working in this project. They are stopped before it is deleted.</p>}
      </>}
      {step === 2 && <>
        <h2 id="dialog-title">What will be deleted</h2>
        <dl className="delete-list">{consequences(start.has, shared).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        <div className="delete-kept"><strong>Kept</strong><ul>{KEPT.map((k) => <li key={k}>{k}</li>)}</ul></div>
        <label className="delete-check"><input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)}/><span>{UNDERSTAND}</span></label>
      </>}
      {step === 3 && <>
        <h2 id="dialog-title">Type the project’s name to delete it</h2>
        <p className="dialog-description">Type <strong className="delete-name">{start.name}</strong> exactly as it is written.</p>
        <div className="form-fields"><label>Project name<input autoFocus value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)}/></label></div>
      </>}
      {error && <div className="setup-error" role="alert"><span>{error}</span></div>}
      <div className="dialog-footer">
        {step > 1 && <button className="button" type="button" disabled={busy} onClick={back}>Back</button>}
        <button className="button" type="button" disabled={busy && step === 3} onClick={onClose}>Cancel</button>
        {step < 3
          ? <button className="button primary-button" type="submit" disabled={busy || (step === 2 && !understood)}>Continue</button>
          : <button className="button primary-button danger-fill" type="submit" disabled={busy || !matches}>{busy ? 'Deleting…' : 'Permanently Delete Project'}</button>}
      </div>
    </form>
  );
}

// Cards in the corner: an offer to take over a project, and how far the deletions have come. A deleted project is not in the sidebar any more.
export function LifecycleNotices({ view, onView, notify }) {
  const api = teamsApi();
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(() => new Set());
  const seen = useRef(new Set());
  for (const d of view?.deletions || []) if (d.state !== 'deleted') seen.current.add(d.id);
  const offers = incomingOffers(view);
  const deletions = shownDeletions(view, seen.current, hidden);
  if (!api?.answerOwnership || (!offers.length && !deletions.length)) return null;
  const run = async (fn, done) => {
    setBusy(true);
    try { const v = await fn(); if (v?.status) onView(v); if (done) notify?.(done); } catch (e) { notify?.(message(e)); } finally { setBusy(false); }
  };
  return (
    <div className="project-join project-notices" role="region" aria-label="Projects">
      {offers.map((o) => {
        const names = ((view.teams || []).find((t) => t.id === o.teamId)?.projects || []).map((p) => p.name).join(', ') || o.teamName;
        return <div key={o.teamId} className="project-join-card">
          <div className="project-join-text"><strong>{names}</strong><small>{displayName(o.username)} wants you to take over this project as its owner.</small></div>
          <OfferButtons offer={o} disabled={busy} run={run}/>
        </div>;
      })}
      {deletions.map((d) => {
        const t = deletionLine(d);
        return <div key={d.id} className="project-join-card" aria-live="polite">
          <div className="project-join-text"><strong>{t.tone === 'busy' && <span className="project-join-spin" aria-hidden="true"/>}{t.title}{d.name ? `: ${d.name}` : ''}</strong><small>{t.line}</small></div>
          <div className="project-join-actions">
            {t.tone === 'failed' && <button type="button" className="button primary-button" disabled={busy} onClick={() => run(() => api.deletionRetry(d.id))}>Try again</button>}
            <button type="button" className="button" onClick={() => setHidden((h) => new Set(h).add(`${d.id}:${d.state}`))}>{d.state === 'deleted' ? 'OK' : 'Hide'}</button>
          </div>
        </div>;
      })}
    </div>
  );
}
