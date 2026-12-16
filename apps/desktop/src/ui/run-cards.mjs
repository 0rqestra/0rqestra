// Run cards on the team canvas: which ones show, in what order and where, so a card never lies on another and
// the active work is always on top. Pure, so it is unit-tested. Finished cards are collapsed under their agent
// ("3 earlier") and open as an ordered list instead of as loose cards; what is hidden stays in the agent's
// history (AgentPanel) and in the run's log.
//
// A card: { id, agentId, state: 'working' | 'waiting' | 'failed' | 'done', at, opened? }.
export const CARD_W = 224;
export const CARD_H = 76;
export const CARD_GAP = 12;
export const SHOW_DONE_KEY = 'orqestra-show-done-runs';

const RANK = { working: 0, waiting: 1, failed: 2, done: 3 };
// Active and waiting always show; a failed card shows until it has been opened; a done card only when asked.
export const isActive = (c) => c.state === 'working' || c.state === 'waiting' || (c.state === 'failed' && !c.opened);
export const visibleCards = (cards, showDone) => cards.filter((c) => isActive(c) || showDone);
export const earlierCount = (cards, agentId) => cards.filter((c) => c.agentId === agentId && !isActive(c)).length;

// The order in a stack: active first (newest first), then failed, then done.
export const byImportance = (a, b) => (RANK[a.state] ?? 9) - (RANK[b.state] ?? 9) || (b.at || 0) - (a.at || 0) || String(a.id).localeCompare(String(b.id));

// A column per agent, under the agent (`anchors[agentId] = { x, y }`, the agent's box), cards stacked in order.
// Columns that would meet are pushed apart, so nothing overlaps. Returns [{ ...card, x, y, z }] (z: higher is on top).
export function layoutCards(cards, anchors, { showDone = false, w = CARD_W, h = CARD_H, gap = CARD_GAP } = {}) {
  const shown = visibleCards(cards, showDone).sort(byImportance);
  const columns = new Map();
  for (const c of shown) { if (!columns.has(c.agentId)) columns.set(c.agentId, []); columns.get(c.agentId).push(c); }
  const placed = [];
  const taken = [];
  const hit = (a, b) => a.x < b.x + w + gap && b.x < a.x + w + gap && a.y < b.y + h + gap && b.y < a.y + h + gap;
  for (const [agentId, list] of [...columns.entries()].sort((a, b) => (anchors[a[0]]?.x ?? 0) - (anchors[b[0]]?.x ?? 0))) {
    const base = anchors[agentId] || { x: 0, y: 0 };
    let x = base.x;
    // Move the whole column right until none of its cards meets a card already placed.
    for (let guard = 0; guard < 200; guard += 1) {
      const probe = list.map((_, i) => ({ x, y: base.y + i * (h + gap) }));
      if (!probe.some((p) => taken.some((t) => hit(p, t)))) break;
      x += w + gap;
    }
    list.forEach((c, i) => { const p = { ...c, x, y: base.y + i * (h + gap), z: shown.length - shown.indexOf(c) }; placed.push(p); taken.push(p); });
  }
  return placed;
}

// "Fit" counts only what is shown.
export const fitBoxes = (agentBoxes, placed) => [...agentBoxes, ...placed.map((c) => ({ x: c.x, y: c.y }))];

// Which finished cards to drop from the canvas (they stay in history): the done ones older than `keepMs`, or all
// of them when a new run starts. Never a card that waits for the person, or one that failed and was not opened.
export function pruneDone(cards, { now = Date.now(), keepMs = 10 * 60 * 1000, newRun = false } = {}) {
  return cards.filter((c) => isActive(c) || !(newRun || now - (c.at || 0) > keepMs));
}

// The choice is kept per project.
export function readShowDone(storage, projectId) {
  try { return Boolean(JSON.parse(storage.getItem(SHOW_DONE_KEY) || '{}')[projectId]); } catch { return false; }
}
export function saveShowDone(storage, projectId, value) {
  let all;
  try { all = JSON.parse(storage.getItem(SHOW_DONE_KEY) || '{}') || {}; } catch { all = {}; }
  if (value) all[projectId] = true; else delete all[projectId];
  try { storage.setItem(SHOW_DONE_KEY, JSON.stringify(all)); } catch { /* The choice still applies for this session. */ }
  return Boolean(value);
}
