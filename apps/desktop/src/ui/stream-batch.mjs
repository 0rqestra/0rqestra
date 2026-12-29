// A reply arrives a few words at a time, often dozens of pieces a second. Drawing the window and saving every project
// for each piece made long chats stutter while a reply was written. These helpers join that work up; nothing is lost
// and nothing changes order.

// The window draws about once a frame. Without frames (a hidden window), a timer still shows the words soon.
const nextFrame = (fn) => {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    fn();
  };
  if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(run);
  setTimeout(run, 50);
};

// The pieces of one reply's text are joined and handed to `apply` together, once per frame. Any other event of that
// reply (it is routed, an agent starts, it ends) first hands over the words that came before it, so `apply` sees the
// events in the order they came. Replies are kept apart by their request id.
export function deltaBatcher(apply, schedule = nextFrame) {
  const waiting = new Map();
  let planned = false;
  const flush = () => {
    planned = false;
    const all = [...waiting];
    waiting.clear();
    for (const [requestId, text] of all) apply(requestId, { type: 'delta', text });
  };
  return {
    push(requestId, event) {
      if (event && event.type === 'delta' && typeof event.text === 'string') {
        waiting.set(requestId, (waiting.get(requestId) ?? '') + event.text);
        if (!planned) {
          planned = true;
          schedule(flush);
        }
        return;
      }
      if (waiting.has(requestId)) {
        const text = waiting.get(requestId);
        waiting.delete(requestId);
        apply(requestId, { type: 'delta', text });
      }
      apply(requestId, event);
    },
    flush,
  };
}

// Whether work is going on that changes the projects many times a second: a reply being written, a plan being made
// or a team run.
export function workIsLive(projects) {
  for (const p of Array.isArray(projects) ? projects : []) {
    // Chats that are not open keep working too (spaces.mjs).
    const lists = [p?.messages, ...(Array.isArray(p?.chats) ? p.chats.map((c) => c?.messages) : [])];
    for (const m of lists.flatMap((l) => (Array.isArray(l) ? l : []))) {
      if (m?.status === 'streaming' || m?.planning?.status === 'running' || m?.run?.status === 'running') return true;
    }
  }
  return false;
}

// Saving writes every project and chat at once. At rest each change is written at once, as before. While work is live
// (`busy`), changes are written together at most every `wait` ms: a reply being written no longer copies the whole
// workspace for each new word. flush() writes what is waiting, for when the window closes or is hidden.
export function saveBatcher(write, { wait = 1000, schedule = (fn, ms) => setTimeout(fn, ms), cancel = (t) => clearTimeout(t) } = {}) {
  let waiting = null;
  let timer = null;
  const flush = () => {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
    if (!waiting) return;
    const { value } = waiting;
    waiting = null;
    write(value);
  };
  return {
    save(value, busy = false) {
      waiting = { value };
      if (!busy) flush();
      else if (timer === null) timer = schedule(flush, wait);
    },
    flush,
    pending: () => waiting !== null,
  };
}
