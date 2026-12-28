// The label under a reply or run (the model and level with its company's logo, or "Orqestra AI · 3 models · 4
// agents") and the details it opens: which models assessed the task, wrote the answer and reviewed it, with their
// level, tokens, cost and time, and any switch on the way. Built by reply-facts.mjs from real calls only.
import React, { useEffect, useRef, useState } from 'react';
import { AILogo } from './AddAI.jsx';
import { useNow } from './Activity.jsx';
import { elapsed } from './live-chat.mjs';
import { liveActivity, replyEndedText } from './reply-facts.mjs';

// Text for screen readers only: in the page, but not drawn.
const SPOKEN = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, border: 0, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' };

// While a reply is written: the model's logo and name, what it does now and the time so far, on one quiet line.
// A screen reader hears what it does when that changes ("Thinking", "Writing", "Still thinking"), not the clock every
// second. When the reply ends it hears "Reply ready" (or "Reply stopped") from a region that is there from the start
// of the reply, so the words are not lost; a reply that was already over when the chat opened says nothing.
export function LiveStatus({ status, since, state = 'streaming' }) {
  const streaming = state === 'streaming';
  const now = useNow(streaming);
  const [ended, setEnded] = useState('');
  const was = useRef(state);
  useEffect(() => {
    if (was.current === 'streaming' && !streaming) setEnded(replyEndedText(state));
    was.current = state;
  }, [state, streaming]);
  // The same element in the same place before and after the reply ends (null holds the place of the line).
  const said = <span className="live-status-said" role="status" style={SPOKEN}>{ended}</span>;
  if (!streaming || !status) return <>{null}{said}</>;
  // As on orqestra.se: what it does now in shimmering text and three pulsing dots ("Thinking", after a while "Still
  // thinking"), then who does it and the time so far.
  const activity = liveActivity(status.activity, since ? now - since : 0);
  return <><span className="live-status">
    <span className="live-status-activity" role="status">{activity}</span>
    <span className="live-dots" aria-hidden="true"><i/><i/><i/></span>
    {status.name && <><span className="live-status-sep">·</span>{status.orqestra ? <span className="who-multi live-status-mark" aria-hidden="true"/> : status.vendor ? <AILogo id={status.vendor} size={12} className="live-status-logo"/> : null}<span className="live-status-name">{status.name}</span></>}
    {since ? <><span className="live-status-sep">·</span><span className="live-status-time">{elapsed(Math.max(0, now - since))}</span></> : null}
  </span>{said}</>;
}

export function WhoLabel({ label }) {
  if (!label) return null;
  return <span className="who-label">{label.vendor && <AILogo id={label.vendor} size={13} className="who-logo"/>}{label.multi && <span className="who-multi" aria-hidden="true"/>}<span>{label.text}</span></span>;
}

export function ReplyDetails({ facts, title = 'How this reply was made' }) {
  if (!facts) return null;
  return (
    <div className="reply-facts" role="region" aria-label={title}>
      {facts.about.length > 0 && <dl className="reply-facts-about">{facts.about.map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>}
      {facts.sections.map((s) => (
        <section key={s.title} className="reply-facts-section">
          <h4>{s.title}</h4>
          <ul>
            {s.calls.map((c, i) => (
              <li key={i}>
                <div className="reply-facts-model">{c.vendor && <AILogo id={c.vendor} size={14}/>}<strong>{c.name}</strong>{c.effort && <span className="reply-facts-effort">{c.effort}</span>}</div>
                {c.task && <p className="reply-facts-task">{c.task}</p>}
                <p className="reply-facts-numbers">{c.facts.join(' · ')}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {facts.changes.length > 0 && <section className="reply-facts-section"><h4>Changes along the way</h4><ul className="reply-facts-plain">{facts.changes.map((c, i) => <li key={i}>{c}</li>)}</ul></section>}
      {facts.review && <section className="reply-facts-section"><h4>Quality review</h4><p className="reply-facts-plain">{facts.review}</p></section>}
      {facts.total.length > 0 && <dl className="reply-facts-total">{facts.total.map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>}
    </div>
  );
}
