// The Row view: the project's living tree (docs/project-view-plan.md). People on top, Orqestra under them, the twelve
// AI families on a rail, and below them one box per model or agent that really works now, with the products they
// make. project-tree.mjs builds and places it all from real records; this file only draws it.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AILogo } from './AddAI.jsx';
import { isCustomerApp } from './flavor-ui.mjs';
import { Pic } from './Avatars.jsx';
import { useNow } from './Activity.jsx';
import { elapsed, previewUrl } from './live-chat.mjs';
import { useLiveWork } from './LiveWork.jsx';
import { actionsFor, between, CUSTOMER_FAMILIES, docGlance, FAMILIES, heldThinking, lightsPending, modelList, MOVE_MS, NARROW_TREE, pinchCamera, projectTree, relayout, sameData, sameForTree, treeLayout, treeLights, WORLD } from './project-tree.mjs';

const LEAVE_MS = 650;

// One action from a box's details: a short text box and a send button. The action does the real thing (group chat,
// shared tasks, a direct request) and says how it went; nothing is shown as sent before it was.
function Compose({ action, onSend }) {
  const [text, setText] = useState('');
  const [state, setState] = useState({ busy: false, done: null, error: null });
  const send = async (e) => {
    e.preventDefault();
    if (!text.trim() || state.busy) return;
    setState({ busy: true, done: null, error: null });
    try {
      const done = await onSend(text);
      if (done === false) {
        setState({ busy: false, done: null, error: null });
        return;
      }
      setText('');
      setState({ busy: false, done: typeof done === 'string' ? done : 'Sent.', error: null });
    } catch (err) {
      setState({ busy: false, done: null, error: String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    }
  };
  const long = text.length > action.max;
  return (
    <form className="pt-compose" onSubmit={send}>
      <label><span>{action.label}</span>
        <textarea rows={action.max > 300 ? 3 : 2} value={text} placeholder={action.placeholder} onChange={(e) => { setText(e.target.value); if (state.done || state.error) setState({ busy: false, done: null, error: null }); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(e); }} />
      </label>
      {action.hint && <small>{action.hint}</small>}
      {long && <small className="pt-compose-error">At most {action.max} characters.</small>}
      {state.error && <small className="pt-compose-error" role="alert">{state.error}</small>}
      {state.done && <small className="pt-compose-done" role="status">{state.done}</small>}
      <button type="submit" className="pt-action" disabled={!text.trim() || long || state.busy}>{state.busy ? 'Sending…' : action.id === 'task' ? 'Add task' : action.id === 'ask' ? 'Send request' : 'Send'}</button>
    </form>
  );
}
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.2;
const VENDOR = Object.fromEntries([...FAMILIES, ...CUSTOMER_FAMILIES].map((f) => [f.id, f.vendor]));

// The Add AI catalogue, read once (the same list as AI & Billing): which families could be connected there.
let catalogOnce = null;
function useCatalog() {
  const [catalog, setCatalog] = useState([]);
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.connections : null;
    if (!api?.catalog) return undefined;
    let live = true;
    catalogOnce ||= Promise.resolve(api.catalog()).then((r) => (Array.isArray(r?.catalog) ? r.catalog : [])).catch(() => { catalogOnce = null; return []; });
    catalogOnce.then((c) => live && setCatalog(c));
    return () => { live = false; };
  }, []);
  return catalog;
}

// Boxes that just left stay a moment with a fading class, so folding away is soft instead of instant.
function useLeaving(items) {
  const last = useRef(new Map());
  const [leaving, setLeaving] = useState([]);
  // One timer per departure, cleared only on unmount: a re-render before it fires must not cancel it, or the box
  // would stay behind for good (drawn over the boxes that took its place).
  const timers = useRef(new Set());
  useEffect(() => () => { for (const t of timers.current) clearTimeout(t); timers.current.clear(); }, []);
  useEffect(() => {
    const ids = new Set(items.map((i) => i.id));
    const gone = [...last.current.values()].filter((i) => !ids.has(i.id));
    last.current = new Map(items.map((i) => [i.id, i]));
    if (!gone.length) return;
    setLeaving((l) => [...l.filter((x) => !ids.has(x.id) && !gone.some((g) => g.id === x.id)), ...gone]);
    const t = setTimeout(() => {
      timers.current.delete(t);
      setLeaving((l) => l.filter((x) => !gone.some((g) => g.id === x.id)));
    }, LEAVE_MS);
    timers.current.add(t);
  }, [items]);
  return leaving.filter((x) => !items.some((i) => i.id === x.id));
}

// The product's picture in its box (thumbSource, project-tree.mjs): its own entry page or running app in a small locked
// frame, its image, or a small page with its document's title and first lines. A stopped app shows the last still of it
// from this computer; with no picture at all the box draws a small window with the product's name, never a bare icon.
// It is read from this computer only (no server), and drawn again at most every 15 s while the files change, so a busy
// team does not keep reloading it.
const THUMB_MS = 15000;
function useSettled(value, ms) {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (value === shown) return undefined;
    const wait = Math.max(0, last.current + ms - Date.now());
    const t = setTimeout(() => { last.current = Date.now(); setShown(value); }, wait);
    return () => clearTimeout(t);
  }, [value, shown, ms]);
  return shown;
}
// A still of the running app is taken from its live box (main/team/product-stills.ts) a few seconds after the page has
// loaded, and only when the box is whole in the window, has not moved for a moment and nothing covers it.
const STILL_AFTER_MS = 4000;
function useStillTaker(ref, thumb) {
  const save = typeof window !== 'undefined' ? window.orqestra?.team?.saveProductStill : null;
  const timers = useRef([]);
  useEffect(() => () => { timers.current.forEach(clearTimeout); timers.current = []; }, []);
  return useCallback(() => {
    if (!save || !thumb.projectId || !thumb.productId) return;
    const boxNow = () => {
      const el = ref.current;
      if (!el || document.hidden) return null;
      const r = el.getBoundingClientRect();
      if (r.width < 60 || r.left < 0 || r.top < 0 || r.right > window.innerWidth || r.bottom > window.innerHeight) return null;
      // Its middle and four corners: nothing else (a menu, a toast, another box) may lie over the picture.
      const node = el.closest('.pt-node');
      const points = [[r.width / 2, r.height / 2], [4, 4], [r.width - 4, 4], [4, r.height - 4], [r.width - 4, r.height - 4]];
      const clear = points.every(([dx, dy]) => document.elementFromPoint(r.left + dx, r.top + dy)?.closest('.pt-node') === node);
      return clear ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
    };
    timers.current.push(setTimeout(() => {
      const first = boxNow();
      if (!first) return;
      timers.current.push(setTimeout(() => {
        const box = boxNow();
        const still = box && ['x', 'y', 'width', 'height'].every((k) => Math.abs(box[k] - first[k]) < 1);
        if (still) save(thumb.projectId, thumb.productId, box).catch(() => {});
      }, 300));
    }, STILL_AFTER_MS));
  }, [save, thumb.projectId, thumb.productId]);
}
// percent: how far the product has come while it is built (its tasks done), as a number in the corner and a bar along
// the bottom of its picture; null when it is not being built.
function ProductThumb({ thumb, host, kind, percent = null }) {
  const at = useSettled(thumb.at || 0, THUMB_MS);
  const box = useRef(null);
  const [text, setText] = useState(null);
  const [still, setStill] = useState(null);
  const team = typeof window !== 'undefined' ? window.orqestra?.team : null;
  const takeStill = useStillTaker(box, thumb);
  useEffect(() => {
    if (thumb.type !== 'doc' || !team?.readDocument || !thumb.projectId || !thumb.entry) return undefined;
    let alive = true;
    team.readDocument(thumb.projectId, thumb.entry).then((d) => { if (alive) setText(String(d?.text || '').slice(0, 20_000)); }).catch(() => {});
    return () => { alive = false; };
  }, [thumb.type, thumb.projectId, thumb.entry, at]);
  useEffect(() => {
    if (thumb.type !== 'none' || !team?.productStill || !thumb.projectId || !thumb.productId) { setStill(null); return undefined; }
    let alive = true;
    team.productStill(thumb.projectId, thumb.productId).then((s) => { if (alive) setStill(typeof s === 'string' && s.startsWith('data:image/jpeg;base64,') ? s : null); }).catch(() => {});
    return () => { alive = false; };
  }, [thumb.type, thumb.projectId, thumb.productId]);
  const glance = useMemo(() => (thumb.type === 'doc' ? docGlance(text, thumb.title) : null), [thumb.type, text, thumb.title]);
  const url = thumb.type === 'app' ? `orqestra-preview://${thumb.host}/?v=${at}` : (thumb.type === 'page' || thumb.type === 'image') && host ? previewUrl(host, { entry: thumb.entry }, at) : null;
  const done = percent === null ? null : <><span className="pt-pct">{percent}%</span><span className="pt-bar"><i style={{ width: `${percent}%` }}/></span></>;
  if (thumb.type === 'image' && url) return <span className="pt-thumb"><img src={url} alt="" draggable={false}/>{done}</span>;
  if ((thumb.type === 'page' || thumb.type === 'app') && url) return <span className="pt-thumb is-page" ref={box}><iframe src={url} title="" tabIndex={-1} aria-hidden="true" sandbox="allow-scripts allow-same-origin" loading="lazy" onLoad={thumb.type === 'app' ? takeStill : undefined}/>{done}</span>;
  if (glance) {
    return <span className="pt-thumb is-doc"><span className="pt-page">{glance.title && <b>{glance.title}</b>}{glance.body ? <span>{glance.body}</span> : <><i/><i/><i/></>}</span>{done}</span>;
  }
  if (still) return <span className="pt-thumb is-still"><img src={still} alt="" draggable={false}/><span className="pt-still-mark" aria-hidden="true"><svg viewBox="0 0 10 10"><path d="M3 2l5 3-5 3z" fill="currentColor"/></svg></span>{done}</span>;
  return <span className="pt-thumb is-mock"><span className="pt-window"><span className="pt-window-bar"><i/><i/><i/></span><span className="pt-window-body"><ProductIcon kind={kind}/>{thumb.title && <b>{thumb.title}</b>}</span></span>{done}</span>;
}

const ProductIcon = ({ kind }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    {kind === 'Document'
      ? <><path d="M4 1.5h5.5L12.5 4.5v10h-8.5z"/><path d="M9.5 1.5v3h3M6 8h4.5M6 10.5h4.5"/></>
      : <><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M1.5 5.5h13M4 4h.01M6 4h.01"/></>}
  </svg>
);

// A working agent's status line, like a terminal's: a spinner, what it does now, and for how long. Only this line
// ticks every second, so a working tree does not draw itself again each second.
function Doing({ doing, since }) {
  const now = useNow(true);
  return <span className="pt-doing"><i className="pt-spin" aria-hidden="true"/><span className="pt-doing-what">{doing}</span>{since ? <time>{elapsed(Math.max(0, now - since))}</time> : null}</span>;
}

const initial = (name) => String(name || '?').trim().charAt(0).toUpperCase() || '?';
const PRESENCE_TEXT = { online: 'Online', away: 'Away', offline: 'Offline', connecting: 'Connecting…', reconnecting: 'Reconnecting…', unavailable: 'Status unavailable' };

// The facts shown when a box is clicked.
function factsFor(item, tree, now) {
  if (!item) return [];
  if (item.kind === 'person') {
    const p = item.data;
    return [
      { label: 'Status', value: p.line === 'Working' ? 'Working' : PRESENCE_TEXT[p.presence] || 'Online' },
      { label: 'Role', value: p.you ? 'Your messages start the work. Orqestra plans it and gives it to the AIs.' : 'Works with you in this shared project.' },
    ];
  }
  if (item.kind === 'orq') {
    const lead = tree.families.find((f) => f.line.startsWith('Lead · '));
    return [
      { label: 'Now', value: tree.orq.line },
      { label: 'Role', value: 'Conducts the work: chooses the models, gives out tasks and checks the results. No model is a permanent Manager.' },
      ...(lead ? [{ label: 'Lead', value: `${lead.line.slice(7)} (${lead.name})` }] : []),
    ];
  }
  if (item.kind === 'fam') {
    const f = item.data;
    if (!f.connected) return [{ label: 'Status', value: 'Not connected' }, { label: 'To use it', value: !f.available ? 'Not available in Orqestra yet.' : tree.customer ? 'Add your own API key under Plan and usage, and Orqestra can give it work.' : 'Connect it in AI accounts, and Orqestra can give it work.' }];
    return [
      { label: 'Status', value: f.working ? `${f.working} working now` : 'Connected' },
      { label: 'Models', value: modelList(f.models) },
      { label: 'Earlier', value: f.earlier ? `${f.earlier} finished in this chat` : 'Nothing yet in this chat' },
    ];
  }
  if (item.kind === 'agent') {
    const w = item.data;
    const parent = w.parent ? tree.work.find((x) => x.id === w.parent) : null;
    return [
      { label: 'Model', value: `${w.name}${w.model && w.model !== w.name ? ` (${w.model})` : ''}` },
      ...(w.agentName ? [{ label: 'Agent', value: w.agentName }] : []),
      { label: w.state === 'past' ? 'Did' : 'Now', value: w.line },
      ...(w.state !== 'past' && w.since ? [{ label: 'Time', value: elapsed(Math.max(0, now - w.since)) }] : []),
      ...(parent ? [{ label: 'Started by', value: parent.agentName || parent.name }] : []),
      ...(w.lead ? [{ label: 'Lead', value: 'Leads the work now' }] : []),
      ...(w.source === 'partner' ? [{ label: 'Runs for', value: tree.people.find((p) => p.personId === w.userId)?.name || 'A teammate' }] : []),
    ];
  }
  if (item.kind === 'gh') {
    const g = item.data;
    return [
      { label: 'Repository', value: `${g.repo} (private to its owner on GitHub)` },
      { label: 'Now', value: g.line },
      ...(g.branch ? [{ label: 'Branch', value: g.branch }] : []),
      { label: 'Rule', value: 'Each run works on its own branch. Orqestra never merges; you review and merge.' },
      ...(g.history.length > 1 ? [{ label: 'Earlier', value: g.history.slice(1).map((h) => h.line).join(' · ') }] : []),
    ];
  }
  const p = item.data;
  return [
    { label: 'Type', value: p.kind },
    { label: 'Status', value: p.percent !== null && p.percent !== undefined ? `${p.percent}% done · ${p.state}` : p.state },
    { label: 'Made by', value: p.facts.madeBy.length ? p.facts.madeBy.join(', ') : 'Not recorded' },
    ...(p.facts.builtBy.length ? [{ label: 'Built on by', value: p.facts.builtBy.join(', ') }] : []),
    ...(p.facts.reviewedBy.length ? [{ label: 'Reviewed by', value: p.facts.reviewedBy.join(', ') }] : []),
  ];
}

// collab (phase 4): { shared, canAsk(agentId), onMessage(person, text, about), onTask(person, title), onAsk(agentId, text),
// onChat(work) }. Each handler does the real thing and returns a short result line, false (nothing was done), or throws.
// The layout as drawn now: the target layout, or part-way to it while boxes move (MOVE_MS). Only animates while a move
// runs, and not at all for people who ask for reduced motion.
function useMoving(target) {
  const [shown, setShown] = useState(target.pos);
  const from = useRef(target.pos);
  const current = useRef(target.pos);
  useEffect(() => {
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || typeof requestAnimationFrame !== 'function') { current.current = target.pos; setShown(target.pos); return undefined; }
    from.current = current.current;
    const start = performance.now();
    let raf = 0;
    const step = (t) => {
      const k = Math.min(1, (t - start) / MOVE_MS);
      const pos = between(from.current, target.pos, k);
      current.current = pos;
      setShown(pos);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target.pos]);
  // Until the first step of a new move, boxes stay where they were (a new box is at its place).
  return useMemo(() => relayout(target, shown === target.pos ? target.pos : between(shown, target.pos, 0)), [target, shown]);
}

// The value from the last render while same() says nothing in it changed.
function useKept(value, same) {
  const kept = useRef(value);
  if (!same(kept.current, value)) kept.current = value;
  return kept.current;
}

// The tree with Orqestra as its box shows it: its thinking held a moment after it ends (heldThinking, project-tree.mjs),
// worked out while drawing so not one frame shows "Ready" between the plan and the run.
function useHeldThinking(tree) {
  const held = useRef(null);
  const [, wake] = useState(0);
  const { orq, held: next } = heldThinking(tree.orq, held.current);
  held.current = next;
  const until = next?.until || 0;
  useEffect(() => {
    if (!until) return undefined;
    const t = setTimeout(() => wake((n) => n + 1), Math.max(0, until - Date.now()) + 20);
    return () => clearTimeout(t);
  }, [until]);
  return useMemo(() => (orq === tree.orq ? tree : { ...tree, orq }), [tree, orq]);
}

export function ProjectTree({ tools, messages, graph, lead, people, products, liveProjectId = null, selfId = null, Mark, onOpenProduct, onOpenLink = null, collab = null, host = null, customer = false }) {
  const catalog = useCatalog();
  // Teammates' agents from Live Sync (only in a shared project with a Live Event Server; otherwise none).
  const { work: liveWork, connection } = useLiveWork(liveProjectId);
  const partners = useMemo(() => (liveProjectId && connection !== 'off' ? (liveWork?.agents || []).filter((a) => a.userId !== selfId) : []), [liveProjectId, connection, liveWork, selfId]);
  const [picked, setPicked] = useState(null);
  // The tree, its layout and its lights are worked out again only when what they show changes: a reply that grows by a
  // word keeps the messages they came from (sameForTree), and tools, people and products that arrive as new lists with
  // the same content keep the lists they had (sameData).
  const shown = useKept(messages, sameForTree);
  const keptTools = useKept(tools, sameData);
  const keptPeople = useKept(people, sameData);
  const keptProducts = useKept(products, sameData);
  const built = useMemo(() => projectTree({ tools: keptTools, catalog, messages: shown, graph, lead, people: keptPeople, products: keptProducts, partners, customer: customer || isCustomerApp(keptTools) }), [keptTools, catalog, shown, graph, lead, keptPeople, keptProducts, partners, customer]);
  const tree = useHeldThinking(built);
  // Compact families when the panel is narrow, and the families in pairs around a trunk when it is as narrow as a
  // phone; decided by the panel's width only, never by the work shown.
  const [compact, setCompact] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const target = useMemo(() => treeLayout(built, { compact, narrow }), [built, compact, narrow]);
  // Boxes move to their new places in steps the view draws itself, and every line is drawn from the same positions
  // in each step, so a branch never comes loose from its box while the tree rearranges (relayout, project-tree.mjs).
  const layout = useMoving(target);
  // The clock ticks only while something works or a light runs.
  // The clock ticks only for a one-off light, or while a working box's details (its time) are open: the steady
  // lights are CSS, so a working tree does not re-render every second.
  const now = useNow(lightsPending(tree) || (picked !== null && tree.counts.working > 0));
  const lights = useMemo(() => treeLights(tree, layout, now), [tree, layout, now]);

  // The camera: fitted to the panel when it opens and when the panel changes size (until the person zooms or pans
  // themselves); zoom with the wheel or the buttons, pan by dragging the background, Fit to see everything again.
  // The camera never moves by itself when work changes, so the tree does not jump.
  const stage = useRef(null);
  const [camera, setCamera] = useState({ x: 0, y: 0, z: 1 });
  const moved = useRef(false);
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const fit = useCallback((force = false) => {
    const el = stage.current;
    if (!el) return;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    const thin = w < NARROW_TREE.below;
    const small = w < 1100 && !thin;
    setCompact(small);
    setNarrow(thin);
    if (moved.current && !force) return;
    moved.current = false;
    const b = treeLayout(treeRef.current, { compact: small, narrow: thin }).bounds;
    // A narrow tree fills the width and grows downwards (drag to see more), so its text stays readable instead of the
    // whole tree shrinking to fit the height.
    const z = Math.max(MIN_ZOOM, Math.min((w - 16) / b.w, thin ? 1.15 : (h - 56) / b.h, 1.15));
    setCamera({ z, x: w / 2 - (b.x + b.w / 2) * z, y: 12 - b.y * z });
  }, []);
  useLayoutEffect(() => {
    const el = stage.current;
    fit();
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => fit());
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  const zoomAt = useCallback((factor, cx, cy) => {
    moved.current = true;
    setCamera((c) => {
      const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.z * factor));
      return { z, x: cx - (cx - c.x) * (z / c.z), y: cy - (cy - c.y) * (z / c.z) };
    });
  }, []);
  // The wheel zooms around the pointer (a listener that can prevent the page from scrolling).
  useEffect(() => {
    const el = stage.current;
    if (!el) return undefined;
    const wheel = (e) => {
      // The details panel scrolls by itself; the wheel zooms only over the tree.
      if (e.target instanceof Element && e.target.closest('.pt-details')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 300), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomAt]);
  // Escape closes a box's details, like a popover in established apps. From inside the details, focus goes back to the
  // box they belong to, so the keyboard stays in the tree.
  const escape = (e) => {
    if (e.key !== 'Escape' || !picked || e.defaultPrevented) return;
    e.preventDefault();
    if (e.target instanceof Element && e.target.closest('.pt-details')) stage.current?.querySelector('.pt-world [aria-pressed="true"], .pt-world [aria-expanded="true"]')?.focus({ preventScroll: true });
    setPicked(null);
  };
  // A drag pans the tree, also one that starts on a box (on a phone the boxes fill most of the panel). The box keeps
  // the pointer until it moves, so a tap still opens it, and a drag that ends on a box opens nothing (dragged).
  const drag = useRef(null);
  const dragged = useRef(false);
  // Two fingers pinch to zoom (pinchCamera); the fingers on the tree, in the panel's coordinates, and the pinch.
  const fingers = useRef(new Map());
  const pinch = useRef(null);
  const spot = (e) => { const r = stage.current.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e) => {
    if (e.button !== 0 || e.target.closest('.pt-details')) return;
    fingers.current.set(e.pointerId, spot(e));
    if (fingers.current.size > 1) {
      // A second finger: the drag becomes a pinch, and nothing opens when the fingers lift.
      const [a, b] = [...fingers.current.values()];
      pinch.current = fingers.current.size === 2 ? { cam: camera, a, b } : null;
      for (const id of fingers.current.keys()) e.currentTarget.setPointerCapture?.(id);
      drag.current = null;
      dragged.current = true;
      moved.current = true;
      return;
    }
    dragged.current = false;
    const onBox = Boolean(e.target.closest('button'));
    drag.current = { x: e.clientX, y: e.clientY, cx: camera.x, cy: camera.y, moved: false, onBox };
    if (!onBox) e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const move = (e) => {
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, spot(e));
    if (pinch.current && fingers.current.size === 2) {
      const [a, b] = [...fingers.current.values()];
      setCamera(pinchCamera(pinch.current, a, b, MIN_ZOOM, MAX_ZOOM));
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < (d.onBox ? 6 : 3)) return;
    if (!d.moved && d.onBox) e.currentTarget.setPointerCapture?.(e.pointerId);
    d.moved = true;
    moved.current = true;
    setCamera((c) => ({ ...c, x: d.cx + dx, y: d.cy + dy }));
  };
  const up = (e) => {
    fingers.current.delete(e.pointerId);
    if (fingers.current.size < 2) pinch.current = null;
    const d = drag.current;
    drag.current = null;
    if (d?.moved) dragged.current = true;
    else if (d && !d.onBox) setPicked(null);
  };
  // The click that ends a drag over a box opens nothing.
  const tapped = () => { if (!dragged.current) return true; dragged.current = false; return false; };
  const zoomButton = (factor) => { const el = stage.current; if (el) zoomAt(factor, el.clientWidth / 2, el.clientHeight / 2); };

  // Every box, in drawing order.
  const items = useMemo(() => [
    ...tree.people.map((p) => ({ id: p.id, kind: 'person', data: p })),
    { id: 'orq', kind: 'orq', data: tree.orq },
    ...tree.families.map((f) => ({ id: `fam:${f.id}`, kind: 'fam', data: f })),
    ...tree.work.map((w) => ({ id: w.id, kind: 'agent', data: w })),
    ...tree.products.map((p) => ({ id: p.id, kind: 'prod', data: p })),
    ...(tree.github || []).map((g) => ({ id: g.id, kind: 'gh', data: g })),
  ], [tree]);
  const leaving = useLeaving(items);
  const last = useRef({});
  for (const i of items) if (layout.pos[i.id]) last.current[i.id] = layout.pos[i.id];
  const chosen = items.find((i) => i.id === picked) || null;

  const box = (item, gone = false) => {
    const at = layout.pos[item.id] || last.current[item.id];
    if (!at) return null;
    const d = item.data;
    let cls = `pt-box pt-${item.kind}`;
    let icon = null;
    let name = '';
    let line = '';
    let extra = null;
    let doing = null;
    if (item.kind === 'person') {
      cls += ` is-${d.presence}${d.asked ? ' is-asked' : ''}`;
      // Orqestra waits for this person's answer to its question: a question mark on their face, and their box pulses.
      icon = <Pic userId={d.avatarId} text={initial(d.name)} className="pt-ic pt-avatar"><i className="pt-presence"/>{d.asked && <i className="pt-asked">?</i>}</Pic>;
      name = d.name;
      line = d.line;
    } else if (item.kind === 'orq') {
      // Waiting for someone's answer (nothing else going on): a gold ring pulses on its mark (the line is long enough
      // without the thinking dots).
      cls += `${d.busy ? ' is-busy' : ''}${d.thinking ? ' is-thinking' : ''}${d.waiting && !d.thinking && !d.busy ? ' is-waiting' : ''}`;
      icon = <span className="pt-ic pt-mark">{Mark ? <Mark size={30}/> : 'O'}</span>;
      name = 'Orqestra';
      line = d.thinking ? <>{d.line}<span className="pt-think" aria-hidden="true"><i/><i/><i/></span></> : d.line;
    } else if (item.kind === 'fam') {
      cls += `${d.connected ? '' : ' is-off'}${d.working ? ' is-used' : ''}`;
      icon = <span className="pt-ic"><AILogo id={d.vendor} size={17}/></span>;
      name = d.name;
      line = d.line;
    } else if (item.kind === 'agent') {
      cls += ` is-${d.state}`;
      icon = <span className="pt-ic"><AILogo id={VENDOR[d.family]} size={17}/></span>;
      name = d.name;
      line = d.state === 'past' ? `Done · ${d.line}` : d.line;
      if (d.lead && d.state !== 'past') extra = <span className="pt-lead">Lead</span>;
      if (d.doing) doing = <Doing doing={d.doing} since={d.since}/>;
    } else if (item.kind === 'gh') {
      cls += ` is-${d.state}`;
      icon = <span className="pt-ic pt-gh-ic"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 7.2v9.6M18 10.2c0 4-6 3.4-11 7"/></svg></span>;
      name = d.name;
      line = d.line;
    } else {
      cls += d.building ? ' is-building' : '';
      icon = <span className="pt-ic pt-prod-ic"><ProductIcon kind={d.kind}/></span>;
      name = d.name;
      line = d.line;
      extra = d.thumb ? <ProductThumb thumb={d.thumb} host={host} kind={d.kind} percent={d.percent ?? null}/> : null;
    }
    if (gone) cls += ' is-leaving';
    if (picked === item.id) cls += ' is-picked';
    const off = item.kind === 'fam' && !d.connected;
    return (
      <div key={item.id} className="pt-node" style={{ left: at.x, top: at.y }} data-id={item.id}>
        <button type="button" className={cls} aria-pressed={picked === item.id} title={[name, typeof line === 'string' ? line : d.line, d.doing].filter(Boolean).join(' · ')} tabIndex={gone ? -1 : 0} onClick={(e) => { e.stopPropagation(); if (!tapped()) return; setPicked(picked === item.id ? null : item.id); if (item.kind === 'prod' && picked !== item.id && onOpenProduct) onOpenProduct(d.productId); }} aria-disabled={off || undefined}>
          {icon}
          <span className="pt-text"><span className="pt-name">{name}</span>{line && <span className="pt-line">{line}</span>}</span>
          {extra}
          {doing}
        </button>
        {item.kind === 'fam' && d.earlier > 0 && !gone && (
          <button type="button" className={`pt-hist${layout.narrow && Math.abs(at.x - WORLD.mid) > 1 ? (at.x < WORLD.mid ? ' is-left' : ' is-right') : ''}`} aria-expanded={picked === item.id} title={`Show the ${d.earlier} finished jobs`} onClick={(e) => { e.stopPropagation(); if (!tapped()) return; setPicked(picked === item.id ? null : item.id); }}>
            {`${d.earlier} earlier`}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className={`project-tree ${compact ? 'is-compact' : ''} ${narrow ? 'is-narrow' : ''} ${drag.current?.moved ? 'is-dragging' : ''}`} ref={stage} onKeyDown={escape} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={(e) => { fingers.current.delete(e.pointerId); pinch.current = null; drag.current = null; }}>
      <div className="pt-world" style={{ width: WORLD.width, transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})` }}>
        <svg className="pt-edges" width={WORLD.width} height="2000" aria-hidden="true">
          {layout.edges.map((e) => <path key={e.id} className={`pt-edge ${e.kind}`} d={e.d} pathLength="100"/>)}
          {lights.map((l) => <path key={`light:${l.id}`} className={`pt-light ${l.tone} is-${l.kind}`} d={l.d} pathLength="100"/>)}
        </svg>
        {items.map((i) => box(i))}
        {leaving.map((i) => box(i, true))}
      </div>
      <div className="pt-zoom" role="group" aria-label="Zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomButton(1 / 1.2)}>−</button>
        <span aria-live="off">{Math.round(camera.z * 100)}%</span>
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomButton(1.2)}>+</button>
        <button type="button" className="pt-fit" title={narrow ? 'Fit the tree to the width of the panel' : 'Fit the whole tree in the panel'} onClick={() => fit(true)}>Fit</button>
      </div>
      {chosen && (
        <div className="pt-details" role="dialog" aria-label={`${chosen.data.name || 'Orqestra'}: details`} onClick={(e) => e.stopPropagation()}>
          <div className="pt-details-head"><strong>{chosen.kind === 'orq' ? 'Orqestra' : chosen.data.name}</strong><button type="button" aria-label="Close" onClick={() => setPicked(null)}>×</button></div>
          <dl>{factsFor(chosen, tree, now).map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>
          {chosen.kind === 'fam' && chosen.data.history.length > 0 && (
            <div className="pt-history"><strong>Finished</strong>
              <ol>{chosen.data.history.map((h) => <li key={h.id} className={h.failed ? 'is-failed' : undefined}><span>{h.agentName ? `${h.agentName} · ${h.name}` : h.name}</span><span>{h.failed ? 'Failed' : h.line}</span>{h.at ? <time>{elapsed(Math.max(0, now - h.at))} ago</time> : null}</li>)}</ol>
              {chosen.data.earlier > chosen.data.history.length && <small>{chosen.data.earlier - chosen.data.history.length} earlier not shown</small>}
            </div>
          )}
          {chosen.kind === 'prod' && chosen.data.facts.history.length > 0 && (
            <div className="pt-history"><strong>History</strong>
              <ol>{chosen.data.facts.history.map((h) => <li key={h.id}><span>{h.what}</span><span>{h.who}</span>{h.at ? <time>{elapsed(Math.max(0, now - h.at))} ago</time> : null}</li>)}</ol>
              {chosen.data.facts.changes > chosen.data.facts.history.length && <small>{chosen.data.facts.changes - chosen.data.facts.history.length} earlier not shown</small>}
            </div>
          )}
          {actionsFor(chosen, { shared: Boolean(collab?.shared), canAsk: collab?.canAsk, personName: (uid) => tree.people.find((p) => p.personId === uid)?.name }).map((a) => {
            if (a.id === 'open') return onOpenProduct ? <button key={a.id} type="button" className="pt-action" onClick={() => onOpenProduct(chosen.data.productId)}>Open</button> : null;
            if (a.id === 'github') return onOpenLink ? <button key={a.id} type="button" className="pt-action" onClick={() => onOpenLink(chosen.data.url)}>{a.label}</button> : null;
            if (a.id === 'chat') return collab?.onChat ? <div key={a.id}><button type="button" className="pt-action" onClick={() => collab.onChat(chosen.data)}>{a.label}</button><small className="pt-hint">{a.hint}</small></div> : null;
            const w = chosen.data;
            const person = chosen.kind === 'person' ? w : tree.people.find((p) => p.personId === w.userId);
            const send = a.id === 'ask' ? (t) => collab?.onAsk?.(w.agentId, t)
              : a.id === 'task' ? (t) => collab?.onTask?.(person, t)
              : (t) => collab?.onMessage?.(person, t, chosen.kind === 'agent' ? w.task : null);
            if (!collab || !person && a.id !== 'ask') return null;
            return <Compose key={`${chosen.id}:${a.id}`} action={a} onSend={send} />;
          })}
        </div>
      )}
    </div>
  );
}

