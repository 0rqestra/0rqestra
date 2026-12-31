import React, { useState } from 'react';
import { agentAnswerView, askerHead, optionForKey } from './live-chat.mjs';

// Phase 6: a specialist's question for the person, in the Manager chat. No model is asked: the answer goes to the
// tasks that asked it (main/team/communication.ts). Who asks and for which task is always shown.
// onChange: the person replaces the saved decision (action 'replace', with the new answer) or takes it back ('revoke').
// Options can be picked with the number keys; once answered the card says which option was chosen and who got it.
export function AgentQuestionCard({ m, onAnswer, onChange, busy }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const options = m.options || [];
  const view = agentAnswerView(m);
  const send = (answer) => {
    if (!answer.trim() || busy) return;
    if (m.answered && editing && onChange) { onChange(m, 'replace', answer.trim()); setEditing(false); setText(''); return; }
    if (!m.answered) onAnswer(m, answer.trim());
  };
  const open = !m.answered || editing;
  const head = askerHead(m);
  return (
    <div className={`message message-assistant agent-question${open ? ' is-open' : ''}`} tabIndex={open && options.length ? 0 : undefined}
      onKeyDown={(e) => { if (!open || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return; const o = optionForKey(e.key, options); if (o) { e.preventDefault(); send(o); } }}>
      <div className="aq-head">
        <span className="aq-badge" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14"><path d="M6.2 6.1a1.9 1.9 0 1 1 2.6 1.7c-.5.3-.8.6-.8 1.3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/><circle cx="8" cy="11.6" r="1" fill="currentColor"/></svg></span>
        <span className="aq-who"><strong>{head.who}</strong><span>{m.answered ? 'asked you' : 'needs your answer'}</span>{head.part && <span className="aq-part">for “{head.part}”</span>}</span>
      </div>
      <div className="message-body">
        <p className="aq-question">{m.question}</p>
        {m.why && <p className="aq-why">{m.why}</p>}
        {view && !editing && <div className="agent-question-result" role="status">
          <p><strong>{view.headline}</strong> {view.detail}</p>
          {view.chosen >= 0 && options.length > 1 && <ol className="agent-question-options is-answered">{options.map((o, i) => <li key={o} className={i === view.chosen ? 'is-chosen' : ''} aria-current={i === view.chosen ? 'true' : undefined}>{o}</li>)}</ol>}
          {onChange && !m.revoked && <span className="agent-question-actions"><button type="button" className="button" onClick={() => setEditing(true)}>Change answer</button> <button type="button" className="button" onClick={() => onChange(m, 'revoke')}>Forget this decision</button></span>}
        </div>}
        {open && (
          <div className="agent-question-answer">
            {options.map((o, i) => <button type="button" key={o} className="button" disabled={busy} title={i < 9 ? `Press ${i + 1}` : undefined} onClick={() => send(o)}>{i < 9 && <span className="agent-question-key" aria-hidden="true">{i + 1}</span>}{o}</button>)}
            <form className="aq-form" onSubmit={(e) => { e.preventDefault(); send(text); }}>
              <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={options.length ? 'Or write your own answer' : 'Write your answer'} aria-label="Your answer"
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }} />
              <span className="aq-form-actions">
                {editing && <button type="button" className="button" onClick={() => { setEditing(false); setText(''); }}>Cancel</button>}
                <button type="submit" className="button primary-button" disabled={busy || !text.trim()}>Answer</button>
              </span>
            </form>
            {head.waits && !m.answered && <p className="aq-waits">{head.waits}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
