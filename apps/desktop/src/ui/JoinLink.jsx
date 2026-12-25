import React, { useState } from 'react';
import { INVITED_TEXT, joinError, parseJoin } from './join-link.mjs';

// Shown over the sign-in screen while an invite link waits: the person arrived from a link, so they know why they are asked to sign in.
// Nothing about the project is shown here (nothing is readable before sign-in).
export function JoinInviteBanner() {
  return <div className="join-invite-banner" role="status" style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 10000, padding: '12px 16px', textAlign: 'center', fontSize: 14, fontWeight: 500, background: 'var(--orq-accent, #2f6df6)', color: '#fff' }}>{INVITED_TEXT}</div>;
}

// Before joining from a link: a link can come from anyone, so joining is always the person's own choice.
export function JoinConfirmDialog({ onJoin, onCancel }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const join = async () => {
    setPending(true);
    setError('');
    try { await onJoin(); } catch (err) { setError(joinError(err?.message || err)); } finally { setPending(false); }
  };
  return (
    <div>
      <h2 id="dialog-title">Join this project?</h2>
      <p className="dialog-description">You opened an invite link. If you join, you can see the project’s group chat, checklist and shared files, and the people in it can see your username. Only join if you know who sent the link.</p>
      {error && <p className="agent-muted wizard-problem" role="alert">{error}</p>}
      <div className="dialog-footer">
        <button className="button" type="button" disabled={pending} onClick={onCancel}>Not now</button>
        <button className="button primary-button" type="button" disabled={pending} onClick={join}>Join project</button>
      </div>
    </div>
  );
}

// "Join with a link or code": for someone who got a link and is in the desktop app, where a link does not open the app. They paste it.
export function JoinWithLinkDialog({ onJoin, onClose }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const code = parseJoin(text);
  const submit = async (e) => {
    e.preventDefault();
    if (!code) { setError('That does not look like an invite link. Paste the whole link you were sent.'); return; }
    setPending(true);
    setError('');
    try { await onJoin(code); } catch (err) { setError(joinError(err?.message || err)); } finally { setPending(false); }
  };
  return (
    <form onSubmit={submit}>
      <div className="dialog-heading"><button className="icon-button" type="button" aria-label="Close" onClick={onClose}>×</button></div>
      <h2 id="dialog-title">Join with a link or code</h2>
      <p className="dialog-description">Paste the invite link or code you were sent. You join the project it is for.</p>
      <div className="form-fields"><label>Invite link or code<input autoFocus value={text} onChange={(e) => { setText(e.target.value); setError(''); }} placeholder="https://…/app/#join=…" autoComplete="off" spellCheck={false} autoCapitalize="none" autoCorrect="off" maxLength={500}/></label></div>
      {error && <p className="agent-muted wizard-problem" role="alert">{error}</p>}
      <div className="dialog-footer">
        <button className="button" type="button" onClick={onClose}>Cancel</button>
        <button className="button primary-button" type="submit" disabled={pending || !text.trim()}>Join project</button>
      </div>
    </form>
  );
}
