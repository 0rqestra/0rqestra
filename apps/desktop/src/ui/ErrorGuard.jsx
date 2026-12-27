import React, { useState } from 'react';
import { noteError, reportText } from './problem-report.mjs';

// Keeps a part of the window that fails to draw from taking the whole window with it. Without it React removes
// everything when a render throws, which shows as a blank window, and a saved chat that cannot be drawn would do it again
// at every start. The error is kept for Help → Report a problem.
export class ErrorGuard extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.retry = () => this.setState({ error: null });
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    noteError(this.props.kind || 'render', error, info?.componentStack || '');
  }

  // A new version of what it shows (a reply that streamed further, a run that moved on) is tried again by itself.
  componentDidUpdate(previous) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.retry();
  }

  render() {
    if (!this.state.error) return this.props.children;
    const Fallback = this.props.fallback;
    return Fallback ? <Fallback retry={this.retry} /> : null;
  }
}

// Copies what this window knows about its errors, with the app's version. The person reads it before pasting it.
export async function copyProblemReport() {
  const info = await window.orqestra?.getAppInfo?.().catch(() => null) ?? null;
  const text = reportText({ info, userAgent: navigator.userAgent });
  try {
    // The desktop window may not write the clipboard itself (main.ts grants it only the preview's and the
    // microphone's permissions), so it copies through the main process, as the chat's copy buttons do.
    const copy = window.orqestra?.chat?.copy;
    const copied = copy ? await copy(text) : await navigator.clipboard.writeText(text).then(() => true);
    if (copied === false) throw new Error('Nothing was copied.');
    return 'Copied. Read it before you paste it into your report.';
  } catch {
    return 'Copying did not work here. Say what you did and what happened instead.';
  }
}

// One message that cannot be drawn: the rest of the chat stays.
export function MessageCrash({ retry }) {
  return (
    <div className="message-crash" role="note">
      <span>This message could not be shown.</span>
      <button type="button" className="link-button" onClick={retry}>Try again</button>
    </div>
  );
}

// Nothing closer caught it: the whole window, with a way back.
export function WindowCrash() {
  const [note, setNote] = useState('');
  return (
    <div className="window-crash" role="alert">
      <h1>Something went wrong in this window</h1>
      <p>Your projects and chats are kept. Reload to go on.</p>
      <div className="window-crash-actions">
        <button type="button" className="button primary-button" onClick={() => window.location.reload()}>Reload</button>
        <button type="button" className="button" onClick={async () => setNote(await copyProblemReport())}>Copy details</button>
      </div>
      {note && <p className="window-crash-note" role="status">{note}</p>}
    </div>
  );
}
