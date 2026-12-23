// Shared work on the team canvas: who is working, in which colour, along which links, and how it is drawn.
// Pure, so it is unit-tested. Nothing here changes how runs, tasks or sync work: it only reads what the canvas
// already knows (the shared briefs, the live agent status, this computer's own run) and decides what to show.
//
// Colour is never the only signal: the text ("Working · title"), the dot and the shape of the mark stay on
// every box, in every motion mode.

// ---- One colour per person -------------------------------------------------------------------------------------
// A small palette that reads on the light and the dark canvas, ordered so neighbours differ (a clash moves to
// the next one). Red and green are kept out: they mean "failed" and "done" on the same ring.
export const PALETTE = [
  { name: 'blue', light: '#2563eb', dark: '#7aa7ff' },
  { name: 'orange', light: '#c2410c', dark: '#ffa066' },
  { name: 'magenta', light: '#b81d9c', dark: '#f08ae0' },
  { name: 'teal', light: '#0f766e', dark: '#4fd8c8' },
  { name: 'gold', light: '#a16207', dark: '#f2c14e' },
  { name: 'purple', light: '#7a35e0', dark: '#bda2ff' },
  { name: 'brown', light: '#8a5a3c', dark: '#d9a47f' },
  { name: 'cyan', light: '#0b7fb0', dark: '#62c6ff' },
];
export const ERROR_COLOR = { name: 'error', light: '#c62828', dark: '#ff7a73' };
export const DONE_COLOR = { name: 'done', light: '#2e7d32', dark: '#6fd47a' };

// FNV-1a over the user id: the same on every computer, with no stored state.
export function hashId(id) {
  let h = 0x811c9dc5;
  const s = String(id ?? '');
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
export const personColor = (userId) => PALETTE[hashId(userId) % PALETTE.length];

// Everyone in a project: the colour from the id, and when two people land on the same colour the later id (in
// sorted order, so every computer agrees) takes the next free one.
export function teamColors(userIds = []) {
  const ids = [...new Set(userIds.map(String))].sort();
  const taken = new Set();
  const out = {};
  for (const id of ids) {
    let i = hashId(id) % PALETTE.length;
    for (let n = 0; n < PALETTE.length && taken.has(i); n += 1) i = (i + 1) % PALETTE.length;
    taken.add(i);
    out[id] = PALETTE[i];
    if (taken.size >= PALETTE.length) taken.clear();
  }
  return out;
}
// The value for a CSS custom property: follows the light or dark theme by itself.
export const colorValue = (c) => `light-dark(${c.light}, ${c.dark})`;

// ---- Motion setting ----------------------------------------------------------------------------------------------
export const MOTION_KEY = 'orqestra-motion';
export const MOTIONS = ['system', 'on', 'off'];
export const DEFAULT_MOTION = 'system';
export const MOTION_LABEL = { system: 'Follow system', on: 'Always on', off: 'Off' };
export const MOTION_HELP = {
  system: 'Work animations follow your system setting for reduced motion.',
  on: 'Rings and pulses that show shared work always move, even when the system asks for less motion. Other decoration still follows the system.',
  off: 'Nothing moves. Work is shown with a still ring, a dot and the text.',
};

export function readMotion(storage) {
  try { const v = storage.getItem(MOTION_KEY); return MOTIONS.includes(v) ? v : DEFAULT_MOTION; } catch { return DEFAULT_MOTION; }
}
export function applyMotion(setting, root, storage, prefersReduced = false) {
  const value = MOTIONS.includes(setting) ? setting : DEFAULT_MOTION;
  root.setAttribute('data-motion', value);
  root.setAttribute('data-work-motion', workAnimated(value, prefersReduced) ? 'animated' : 'static');
  try { storage?.setItem(MOTION_KEY, value); } catch { /* The setting still applies for this session. */ }
  return value;
}
// Whether decoration moves: menus, dialogs and new messages easing in. Off stops it; "Always on" is for the work
// animations only, so decoration follows the system then too. CSS animations stop by themselves (app.css); this is
// for the ones started from code (Element.animate), which no style rule reaches.
export const decorationMoves = (setting, prefersReduced) => setting !== 'off' && !prefersReduced;
// Whether the work animations (ring and pulses) move. "Always on" is for them only: they show shared work, they
// are not decoration.
export function workAnimated(setting, prefersReduced) {
  if (setting === 'on') return true;
  if (setting === 'off') return false;
  return !prefersReduced;
}

// ---- What a person is doing --------------------------------------------------------------------------------------
export const ERROR_FLASH_MS = 4000;
export const DONE_FLASH_MS = 2000;
export const FAILED_KEEP_MS = 30 * 60 * 1000;
const time = (b) => (typeof b?.updatedAt === 'number' ? b.updatedAt : Date.parse(b?.updatedAt) || 0);

// working: a run of theirs is going on; waiting: it waits for a teammate; error: it just failed (a few seconds,
// red); failed: it failed and has not been opened yet (still, with a clear status); done: a short green flash;
// idle: nothing. `briefs` are the shared (and this computer's own) work briefs; `busy` says this computer is
// answering or running right now, which counts as working from the moment the message is sent.
export function personPhase({ briefs = [], userId, now = Date.now(), acked = [], busy = null }) {
  const mine = briefs.filter((b) => b.authorId === userId).sort((a, b) => time(b) - time(a));
  const working = mine.find((b) => b.status === 'in_progress');
  if (working) return { phase: 'working', title: working.title || '', runId: working.runId || null, nextChangeAt: null };
  if (busy) return { phase: 'working', title: busy.title || '', runId: null, nextChangeAt: null };
  const blocked = mine.find((b) => b.status === 'blocked');
  if (blocked) return { phase: 'waiting', title: blocked.title || '', runId: blocked.runId || null, nextChangeAt: null };
  const last = mine.find((b) => b.status === 'failed' || b.status === 'completed' || b.status === 'stopped');
  if (last) {
    const age = now - time(last);
    if (last.status === 'failed') {
      if (age < ERROR_FLASH_MS) return { phase: 'error', title: last.title || '', runId: last.runId || null, nextChangeAt: time(last) + ERROR_FLASH_MS };
      if (age < FAILED_KEEP_MS && !acked.includes(last.runId)) return { phase: 'failed', title: last.title || '', runId: last.runId || null, nextChangeAt: null };
    } else if (last.status === 'completed' && age < DONE_FLASH_MS) {
      return { phase: 'done', title: last.title || '', runId: last.runId || null, nextChangeAt: time(last) + DONE_FLASH_MS };
    }
  }
  return { phase: 'idle', title: '', runId: null, nextChangeAt: null };
}

// Who a waiting person waits for: a teammate's reserved files first, else the one teammate who is working now.
export function waitingFor({ userId, reservations = [], briefs = [], names = {}, now = Date.now() }) {
  const live = (r) => r.userId !== userId && (!r.expiresAt || Date.parse(r.expiresAt) > now);
  const r = reservations.find(live);
  if (r) return { who: names[r.userId] || r.name || null, what: r.task || null };
  const others = [...new Set(briefs.filter((b) => b.authorId !== userId && b.status === 'in_progress').map((b) => b.authorId))];
  if (others.length === 1) return { who: names[others[0]] || null, what: null };
  return { who: null, what: null };
}

export const WORKING_PHASES = ['working', 'waiting', 'error', 'failed', 'done'];

// How one person's box is marked. The text, the dot and the ring shape are always there; `moves` only says
// whether the ring and the pulses animate (the motion setting and the system's reduced motion decide).
export function markFor(phase, animated = true) {
  const base = { phase, ring: 'none', dot: false, pulses: false, lock: false, text: false };
  switch (phase) {
    case 'working': return { ...base, ring: animated ? 'pulse' : 'still', dot: true, pulses: true, text: true, moves: animated };
    case 'waiting': return { ...base, ring: animated ? 'breathe' : 'still', dot: true, lock: true, text: true, moves: animated };
    case 'error': return { ...base, ring: animated ? 'flash-red' : 'still-red', dot: true, text: true, moves: animated };
    case 'failed': return { ...base, ring: 'still-red', dot: true, text: true, moves: false };
    case 'done': return { ...base, ring: animated ? 'flash-green' : 'still-green', dot: true, text: true, moves: animated };
    default: return { ...base, moves: false };
  }
}

export function phaseText(phase, { title = '', who = null } = {}) {
  const t = title ? ` · ${title}` : '';
  switch (phase) {
    case 'working': return `Working${t}`;
    case 'waiting': return who ? `Waits for ${who}${t}` : `Waits for a teammate${t}`;
    case 'error': case 'failed': return `Failed${t}`;
    case 'done': return `Done${t}`;
    default: return null;
  }
}

// ---- Active links ------------------------------------------------------------------------------------------------
// The ids of the canvas parts a pulse can travel, so the drawing and the tests agree on them.
export const linkId = {
  person: (userId) => `person:${userId}`,
  bridge: (userId) => `bridge:${userId}`,
  child: (userId, agentId) => `child:${userId}:${agentId}`,
};
const WORKING_AGENT = new Set(['working', 'reviewing', 'waiting_context']);
export const agentIsWorking = (status) => WORKING_AGENT.has(status);

// Which links carry a pulse right now. `people`: [{ userId, phase }]. `agents`: the agents working per person,
// [{ id }] ids of the links from the Manager to where the work is (this computer's tree: the lead link to the AI and
// the arm to the job, or the edge to the agent; a teammate's tree: the edge to the agent from the live status).
// A person who is working or waiting gets the short link from their box to their Manager; a person who is
// working gets the links to their working agents, or, when nothing says where the work is, the link to the
// Team Bridge. A person who waits keeps the links but they are paused (no pulses, a lock). Each link belongs to
// one person, so two people working at once each draw their own colour.
export function activeLinks({ people = [], agents = {} } = {}) {
  const out = new Map();
  const put = (l) => { if (!out.has(l.id)) out.set(l.id, l); };
  for (const p of people) {
    if (p.phase !== 'working' && p.phase !== 'waiting') continue;
    const paused = p.phase === 'waiting';
    put({ id: linkId.person(p.userId), owner: p.userId, kind: 'person', paused });
    const mine = agents[p.userId] || [];
    if (p.phase === 'working' && mine.length) for (const a of mine) put({ id: a.id, owner: p.userId, kind: 'agent', paused: false });
    else put({ id: linkId.bridge(p.userId), owner: p.userId, kind: 'bridge', paused });
  }
  return [...out.values()];
}

// Links that were active a moment ago and are not now: they fade out while the new ones take over.
export function lingering(prev = [], next = [], now, keepMs = 700) {
  const ids = new Set(next.map((l) => l.id));
  const kept = prev.filter((l) => !ids.has(l.id) && (l.leavingAt == null || now - l.leavingAt < keepMs))
    .map((l) => ({ ...l, leaving: true, leavingAt: l.leavingAt ?? now }));
  return [...next.map((l) => ({ ...l, leaving: false, leavingAt: null })), ...kept];
}

// ---- Screen reader text ------------------------------------------------------------------------------------------
// One calm sentence when somebody starts or stops working, never one per pulse.
export function announcement(prev = {}, next = {}, names = {}) {
  const parts = [];
  for (const id of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const a = prev[id]?.phase || 'idle';
    const b = next[id]?.phase || 'idle';
    const on = (x) => x === 'working' || x === 'waiting';
    const who = names[id] || 'A teammate';
    const title = next[id]?.title || prev[id]?.title;
    if (!on(a) && b === 'working') parts.push(`${who} is working${title ? ` on ${title}` : ''}`);
    else if (a === 'working' && b === 'waiting') parts.push(`${who} waits for a teammate`);
    else if (on(a) && b === 'error') parts.push(`${who}'s work failed${title ? `: ${title}` : ''}`);
    else if (on(a) && b === 'failed') parts.push(`${who}'s work failed${title ? `: ${title}` : ''}`);
    else if (on(a) && b === 'done') parts.push(`${who} finished${title ? ` ${title}` : ''}`);
    else if (on(a) && b === 'idle') parts.push(`${who} stopped working`);
  }
  return parts.join('. ');
}
