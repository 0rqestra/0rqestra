// Shared work on the team canvas, drawn: a ring round the working person's box, and pulses in waves along the
// links from them through their Manager to the agent that works. The decisions (colours, phases, links, motion)
// are in work-pulse.mjs; this file only draws them. Everything is SVG/CSS (work-pulse.css): the ring and the
// pulses run on transform and offset, never on layout, and pause while the window is hidden.
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { memberLabel } from './teams-ui.mjs';
import { applyMotion, colorValue, ERROR_COLOR, DONE_COLOR, lingering, markFor, personPhase, phaseText, teamColors, waitingFor, announcement, workAnimated } from './work-pulse.mjs';

// Whether the work animations move now (the Motion setting and the system's reduced-motion, in App).
export const WorkMotion = createContext(true);
export const useWorkAnimated = () => useContext(WorkMotion);

// Applies the Motion setting to the page, and keeps it in step with the system's reduced-motion and with
// the window being hidden (the animations pause then). Returns whether the work animations move.
export function useMotionSetting(setting) {
  // Asked once: App renders this on every word of a reply, and a new query each time also moved the listener each time.
  const [query] = useState(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null));
  const [reduced, setReduced] = useState(Boolean(query?.matches));
  useEffect(() => {
    if (!query) return undefined;
    const on = () => setReduced(query.matches);
    query.addEventListener?.('change', on);
    return () => query.removeEventListener?.('change', on);
  }, [query]);
  useEffect(() => { applyMotion(setting, document.documentElement, localStorage, reduced); }, [setting, reduced]);
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => root.setAttribute('data-hidden', document.hidden ? 'true' : 'false');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  return workAnimated(setting, reduced);
}

// Who works, in what colour and with what text, for everyone in the shared project. `busy` is this computer's
// own run (from the message sent until the run is done); `names` come from the team.
export function useWork({ view, linked, busy = null }) {
  const [now, setNow] = useState(() => Date.now());
  const [acked, setAcked] = useState([]);
  const [said, setSaid] = useState('');
  const last = useRef({});
  const project = linked?.project;
  const members = linked?.team?.members;
  const me = view?.userId;
  const briefs = useMemo(() => {
    if (!project) return [];
    const known = new Set((project.briefs || []).map((b) => b.runId));
    const local = (view?.localBriefs?.[project.id] || []).filter((b) => !known.has(b.runId)).map((b) => ({ ...b, authorId: me }));
    return [...(project.briefs || []), ...local];
  }, [project, view?.localBriefs, me]);
  const colors = useMemo(() => teamColors((members || []).map((m) => m.userId)), [members]);
  const names = useMemo(() => Object.fromEntries((members || []).map((m) => [m.userId, memberLabel(view, m)])), [members, view]);
  const phases = {};
  let nextAt = null;
  for (const m of members || []) {
    const p = personPhase({ briefs, userId: m.userId, now, acked, busy: m.userId === me ? busy : null });
    const waits = p.phase === 'waiting' ? waitingFor({ userId: m.userId, reservations: project?.reservations || [], briefs, names, now }) : { who: null };
    phases[m.userId] = { ...p, who: waits.who, color: colors[m.userId], name: names[m.userId], text: phaseText(p.phase, { title: p.title, who: waits.who }) };
    if (p.nextChangeAt && p.nextChangeAt > now && (nextAt == null || p.nextChangeAt < nextAt)) nextAt = p.nextChangeAt;
  }
  // A timer only for the end of a flash (a few seconds): the pulses themselves never depend on one.
  useEffect(() => {
    if (nextAt == null) return undefined;
    const t = setTimeout(() => setNow(Date.now()), Math.max(50, nextAt - Date.now() + 30));
    return () => clearTimeout(t);
  }, [nextAt]);
  // A calm sentence when somebody starts or stops, not at every pulse.
  const key = Object.entries(phases).map(([id, p]) => `${id}:${p.phase}`).join('|');
  useEffect(() => {
    const text = announcement(last.current, phases, names);
    last.current = Object.fromEntries(Object.entries(phases).map(([id, p]) => [id, { phase: p.phase, title: p.title }]));
    if (text) setSaid(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const ack = (userId) => { const p = phases[userId]; if (p?.phase === 'failed' && p.runId) setAcked((a) => [...a, p.runId]); };
  return { phases, colors, names, said, ack, me };
}

// The live region screen readers hear: one short sentence when somebody starts or stops working.
export function WorkAnnouncer({ text }) {
  return <div className="work-sr" role="status" aria-live="polite" aria-atomic="true">{text}</div>;
}

// The mark on a person's box: the ring round it, and a small icon whose shape tells the state (so colour is not
// the only signal): a dot for working, a lock for waiting, a cross for failed, a tick for done.
export function WorkRing({ phase, color }) {
  const animated = useWorkAnimated();
  const mark = markFor(phase, animated);
  if (mark.ring === 'none') return null;
  const c = phase === 'error' || phase === 'failed' ? ERROR_COLOR : phase === 'done' ? DONE_COLOR : color;
  return <span className={`work-ring work-anim is-${mark.ring} ring-${phase}`} style={{ '--person': colorValue(c) }} aria-hidden="true"/>;
}
export function WorkIcon({ phase, color }) {
  const mark = markFor(phase, true);
  if (!mark.dot) return null;
  const c = phase === 'error' || phase === 'failed' ? ERROR_COLOR : phase === 'done' ? DONE_COLOR : color;
  return <svg className={`work-icon work-anim work-icon-${phase}`} style={{ '--person': colorValue(c) }} width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
    {phase === 'working' && <circle cx="6" cy="6" r="4"/>}
    {phase === 'waiting' && <><rect x="2.5" y="5.5" width="7" height="5" rx="1.2"/><path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" fill="none"/></>}
    {(phase === 'error' || phase === 'failed') && <path d="M3 3l6 6M9 3l-6 6" fill="none"/>}
    {phase === 'done' && <path d="M2.5 6.5l2.5 2.5 4.5-5.5" fill="none"/>}
  </svg>;
}

const dist = (d) => {
  const n = (d.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
  if (n.length < 4) return 60;
  return Math.max(24, Math.hypot(n[n.length - 2] - n[0], n[n.length - 1] - n[1]) * 1.1);
};
const SPEED = 120; // px per second
const WAVES = 3;

// A link carrying one person's work: a still trail in their colour (always there, also without motion), and waves
// of pulses that never stop while the link is active. A waiting link is paused with a lock; a link that is
// no longer active fades out (`leaving`) while the next one takes over.
export function WorkTrail({ d, color, paused = false, leaving = false, lock = null }) {
  const len = dist(d);
  const dur = Math.max(1.4, Math.min(7, len / SPEED));
  const style = { '--person': colorValue(color), '--dur': `${dur}s` };
  return (
    <g className={`work-trail work-anim ${paused ? 'is-paused' : ''} ${leaving ? 'is-leaving' : ''}`} style={style} aria-hidden="true">
      <path className="work-trail-line" d={d}/>
      {!paused && Array.from({ length: WAVES }, (_, i) => (
        <g key={i} className="work-wave" style={{ '--delay': `${(-dur * i) / WAVES}s` }}>
          <circle className="work-pulse work-pulse-tail" r="3" cx="0" cy="0" style={{ offsetPath: `path("${d}")` }}/>
          <circle className="work-pulse" r="4.6" cx="0" cy="0" style={{ offsetPath: `path("${d}")` }}/>
        </g>
      ))}
      {paused && lock && <g className="work-lock" transform={`translate(${lock.x} ${lock.y})`}><circle r="8.5"/><rect x="-4" y="-1" width="8" height="5.5" rx="1.2"/><path d="M-2.4 -1V-2.8a2.4 2.4 0 0 1 4.8 0V-1" fill="none"/></g>}
    </g>
  );
}

// The links that were active a moment ago keep drawing while they fade, so the pulse moves on without a jump.
export function useLinger(links, keepMs = 700) {
  const [shown, setShown] = useState(() => lingering([], links, Date.now(), keepMs));
  const key = links.map((l) => `${l.id}:${l.paused ? 1 : 0}`).join('|');
  const prev = useRef(shown);
  useEffect(() => {
    const next = lingering(prev.current, links, Date.now(), keepMs);
    prev.current = next; setShown(next);
    if (!next.some((l) => l.leaving)) return undefined;
    const t = setTimeout(() => { const cleaned = lingering(prev.current, links, Date.now(), keepMs); prev.current = cleaned; setShown(cleaned); }, keepMs + 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // Current geometry for the active ones (a dragged box moves its link), the last known for the fading ones.
  const byId = new Map(links.map((l) => [l.id, l]));
  return shown.map((l) => (l.leaving ? l : { ...l, ...(byId.get(l.id) || {}), leaving: false }));
}
