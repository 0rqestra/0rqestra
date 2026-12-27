// The start page's message box. Normally the message is not sent anywhere from here: it is carried to the app in window.name
// (kept on a same-origin navigation, never in a URL, cookie or request) and the app puts it in its message box, where
// the person sends it after signing in. The format is the app's (apps/desktop/src/ui/start-draft.mjs).
// When the server has guest chat on (config.js: guestChat, docs/gastlage-forslag.md), a visitor without an account gets a
// few short answers here instead (supabase/functions/guest-chat), and then a box that asks them to log in or sign up.
export const DRAFT_MARK = "orqestra-start-draft";
export const DRAFT_MAX = 8000;
export const TOUCH_ONLY = "(hover: none) and (pointer: coarse)";

export function packDraft(text, now = Date.now()) {
  const t = typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim().slice(0, DRAFT_MAX) : "";
  return t ? JSON.stringify({ [DRAFT_MARK]: 1, text: t, at: now }) : "";
}

export const GUEST_URL = "/supabase/functions/v1/guest-chat";
const GUEST_KEY = "orqestra-guest";
// What the box says when guest chat stops. Every reason ends in the same choice: log in or sign up.
export const STOP_TEXT = {
  guest_limit: ["Thanks for trying Orqestra", "You have used the free questions for today. Log in or sign up for free to keep chatting, save your chats and work in projects with a team of AI models."],
  guest_busy: ["Free chat is busy right now", "Too many people are trying Orqestra at the moment. Log in or sign up for free to keep going now."],
  guest_closed: ["Free chat is paused for today", "Log in or sign up for free to keep chatting."],
  guest_check_failed: ["We could not check your browser", "Log in or sign up for free to chat with Orqestra."],
  guest_network: ["Free chat is full on this network today", "Many people on your network have tried Orqestra today. Log in or sign up for free to keep chatting."],
  guest_slow_down: ["One moment", "You are sending questions quickly. Wait a minute and try again, or log in or sign up for free."],
};
const stopFor = (reason) => STOP_TEXT[reason] ?? STOP_TEXT.guest_busy;

// One guest conversation: starts a guest (after Turnstile) on the first message, then sends the recent turns. Kept in
// the tab's sessionStorage only, so it is gone when the tab closes. Returns { reply } or { stop: reason }.
export function guestClient({ fetch, turnstile, storage, publishableKey }) {
  let state = { guest: null, turns: [], spent: false };
  try { state = { ...state, ...JSON.parse(storage?.getItem(GUEST_KEY) ?? "{}") }; } catch { /* a fresh start */ }
  const save = () => { try { storage?.setItem(GUEST_KEY, JSON.stringify(state)); } catch { /* storage may be off */ } };
  const post = async (body) => {
    try {
      const r = await fetch(GUEST_URL, { method: "POST", headers: { "content-type": "application/json", ...(publishableKey ? { apikey: publishableKey } : {}) }, body: JSON.stringify(body) });
      const v = await r.json().catch(() => ({}));
      return r.ok ? v : { error: typeof v?.error === "string" ? v.error : "guest_busy" };
    } catch {
      return { error: "guest_busy" };
    }
  };
  let starting = null;
  const begin = async () => {
    const token = await (turnstile.take ?? turnstile)().catch(() => null);
    if (!token) return { stop: "guest_check_failed" };
    const s = await post({ action: "start", turnstile: token });
    if (s.error) return { stop: ["guest_closed", "guest_check_failed", "guest_busy", "guest_network", "guest_slow_down"].includes(s.error) ? s.error : "guest_limit" };
    state.guest = s.guest;
    save();
    return null;
  };
  return {
    turnstile,
    get turns() { return state.turns; },
    // Whether the next message starts a guest, so it needs a Turnstile token (fetched ahead with warm()).
    get needsCheck() { return !state.guest && !state.spent; },
    // Starts the guest ahead, when the visitor begins to type (not on page load, so a visit that asks nothing does not
    // use a guest place). The first message then waits only for its answer. A start that fails shows nothing now: the
    // message tries again when it is sent. Never more than one guest at a time per tab.
    prepare() {
      if (state.guest || state.spent || starting) return;
      const p = begin().then((r) => { if (r && starting === p) starting = null; return r; });
      starting = p;
    },
    async send(text) {
      if (state.spent) return { stop: "guest_limit" };
      // A start already under way is waited for, not begun again.
      if (!state.guest && starting) await starting;
      if (!state.guest) {
        const p = begin();
        starting = p;
        const r = await p;
        if (starting === p) starting = null;
        if (r) return r;
      }
      const turns = [...state.turns, { role: "user", content: text }];
      const r = await post({ action: "chat", guest: state.guest, messages: turns.slice(-5) });
      if (r.error) {
        if (r.error === "guest_expired") state.guest = null;
        if (r.error === "guest_limit") state.spent = true;
        save();
        return { stop: ["guest_limit", "guest_closed", "guest_busy", "guest_slow_down"].includes(r.error) ? r.error : "guest_busy" };
      }
      state.turns = [...turns, { role: "assistant", content: String(r.reply ?? "") }];
      if (r.messages_left === 0) state.spent = true;
      save();
      return { reply: state.turns.at(-1).content, last: state.spent };
    },
  };
}

// Turnstile tokens for new guests, from one widget. warm() fetches a token ahead (from page load), take() returns it,
// and a token is used once: the next one resets the same widget instead of rendering a second one in the slot (which
// never answered, and left the send button stuck). A token that expires before it is used is refreshed by the widget
// itself ("refresh-expired": "auto"). A take() that gets no token in time fails.
export function tokenSource({ load, render, reset, timeoutMs = 30_000, timers = globalThis }) {
  let widget = null, token = null, running = false;
  const waiters = [];
  const give = (t) => { running = false; const w = waiters.shift(); if (w) w.done(t); else token = t; };
  const fail = (e) => { running = false; token = null; for (const w of waiters.splice(0)) w.done(null, e); };
  const start = () => {
    running = true;
    Promise.resolve().then(load).then(() => {
      if (widget === null) widget = render({ token: give, error: () => fail(new Error("turnstile")), expired: () => { token = null; } });
      else reset(widget);
    }).catch(fail);
  };
  return {
    warm() { if (!token && !running) start(); },
    take() {
      if (token) { const t = token; token = null; return Promise.resolve(t); }
      return new Promise((resolve, reject) => {
        const w = { done: (t, e) => { timers.clearTimeout(timer); if (e) reject(e); else resolve(t); } };
        const timer = timers.setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); running = false; reject(new Error("turnstile timeout")); }, timeoutMs);
        waiters.push(w);
        if (!running) start();
      });
    },
  };
}

// Cloudflare Turnstile, loaded only when guest chat is on.
function turnstileFor(doc, win, slot, siteKey) {
  let loading = null;
  const load = () => {
    if (win.turnstile) return Promise.resolve();
    loading ??= new Promise((resolve, reject) => {
      const script = doc.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => { loading = null; script.remove(); reject(new Error("turnstile")); };
      doc.head.append(script);
    });
    return loading;
  };
  return tokenSource({
    load,
    render: (on) => { slot.hidden = false; return win.turnstile.render(slot, { sitekey: siteKey, callback: (t) => { slot.hidden = true; on.token(t); }, "error-callback": on.error, "expired-callback": on.expired, "refresh-expired": "auto" }); },
    reset: (id) => { slot.hidden = false; win.turnstile.reset(id); },
  });
}

// The greeting above an empty chat, the app's (live-chat.mjs: greeting) without a name.
export function greeting(hour = new Date().getHours()) {
  return hour < 5 ? "Up late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

export function startPage(doc, win) {
  const form = doc.querySelector("[data-start]");
  const box = form?.querySelector("textarea");
  if (!form || !box) return;
  const settings = win.__ORQESTRA_WEB__?.guestChat;
  const go = () => {
    const packed = packDraft(box.value);
    if (packed) win.name = packed;
    win.location.assign(form.getAttribute("action") || "/app/");
  };
  const hello = doc.querySelector("[data-greeting]");
  if (hello) hello.textContent = greeting();
  const submit = settings?.siteKey ? guestChat(doc, win, form, box, settings) : go;
  form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
  // On a touch screen without a mouse (a phone) the keyboard's return key starts a new line and the arrow sends, as in
  // the app (apps/desktop/src/ui/shortcuts.mjs: sendsOnEnter); Ctrl or Cmd+Enter still sends.
  const touchOnly = () => Boolean(win.matchMedia?.(TOUCH_ONLY).matches);
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && (e.ctrlKey || e.metaKey || !touchOnly())) { e.preventDefault(); submit(); }
  });
  for (const b of doc.querySelectorAll("[data-example]")) {
    b.addEventListener("click", () => { box.value = b.getAttribute?.("data-example") || b.textContent.trim(); box.focus(); });
  }
}

export function guestChat(doc, win, form, box, settings, client = null) {
  const view = form.closest(".chat-view");
  const thread = doc.querySelector("[data-thread]");
  const dialog = doc.querySelector("[data-limit]");
  const note = doc.querySelector("#start-note");
  if (note) note.textContent = "Pick an idea or ask anything. Guests get a few short answers from a free model; log in to have a team of AI agents build it.";
  client ??= guestClient({ fetch: win.fetch.bind(win), turnstile: turnstileFor(doc, win, doc.querySelector("[data-turnstile]"), settings.siteKey), storage: win.sessionStorage, publishableKey: win.__ORQESTRA_WEB__?.publishableKey });
  let last = "", busy = false;
  const line = (who, text) => {
    const li = doc.createElement("li");
    li.className = who === "user" ? "from-user" : "from-orqestra";
    li.textContent = text; // text only, never HTML
    thread.append(li);
    return li;
  };
  // The chat's name in the title row and under Recent, as in the app: its first message ("" for none yet).
  const named = (text) => {
    const title = doc.querySelector("[data-title]"), recent = doc.querySelector("[data-recent]"), entry = doc.querySelector("[data-recent-title]");
    if (title) title.textContent = text || "New chat";
    if (entry) entry.textContent = text;
    if (recent) recent.hidden = !text;
    box.placeholder = text ? "Reply…" : "Describe what you want to build…";
  };
  const calm = win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const follow = (li) => li.scrollIntoView?.({ block: "end", behavior: calm ? "auto" : "smooth" });
  // Pulsing dots while the answer is on its way; after a while it says so, so a slow answer does not look stuck.
  const thinking = () => {
    const li = line("orqestra", "");
    li.classList.add("thinking");
    li.setAttribute("aria-label", "Orqestra is thinking");
    const label = doc.createElement("span");
    label.textContent = "Thinking";
    const dots = doc.createElement("span");
    dots.className = "dots";
    for (let i = 0; i < 3; i += 1) dots.append(doc.createElement("i"));
    li.append(label, dots);
    follow(li);
    const slow = setTimeout(() => { label.textContent = "Still thinking"; }, 8000);
    return { li, slow };
  };
  // The answer appears a few words at a time (at once with reduced motion). Text only, never HTML.
  const reveal = async (li, reply) => {
    li.classList.remove("thinking");
    li.removeAttribute("aria-label");
    const words = reply.split(/(\s+)/);
    if (calm || words.length < 4) { li.textContent = reply; follow(li); return; }
    li.textContent = "";
    for (let i = 0; i < words.length; i += 6) {
      li.textContent += words.slice(i, i + 6).join("");
      await new Promise((r) => win.requestAnimationFrame ? win.requestAnimationFrame(() => r()) : setTimeout(r, 16));
    }
    follow(li);
  };
  const stop = (reason) => {
    const [title, text] = stopFor(reason);
    doc.querySelector("[data-limit-title]").textContent = title;
    doc.querySelector("[data-limit-text]").textContent = text;
    // Focus the heading, not the first link: the Enter that sent the message must not also follow "Log in".
    if (!dialog.open) { dialog.showModal(); doc.querySelector("[data-limit-title]")?.focus(); }
  };
  // The last question goes with the person to the app, as today's draft does.
  for (const a of doc.querySelectorAll("[data-carry]")) a.addEventListener("click", () => { const p = packDraft(last); if (p) win.name = p; });
  doc.querySelector("[data-limit-close]")?.addEventListener("click", () => dialog.close());
  // The check starts when the page has loaded, and the guest when the visitor begins to type, so the first answer
  // waits only for the model.
  const warm = () => { if (client.needsCheck) client.turnstile?.warm?.(); };
  warm();
  box.addEventListener("focus", warm);
  box.addEventListener("input", () => { if (box.value.trim()) client.prepare?.(); });
  for (const t of client.turns) line(t.role, t.content);
  if (client.turns.length) { thread.hidden = false; view?.classList.add("talking"); named(client.turns.find((t) => t.role === "user")?.content ?? ""); }
  return async () => {
    const text = box.value.replace(/\r\n?/g, "\n").trim().slice(0, 2000);
    if (!text || busy) return;
    busy = true; last = text; box.value = "";
    if (!thread.children.length) named(text);
    thread.hidden = false; view?.classList.add("talking");
    const asked = line("user", text);
    const waiting = thinking();
    let r;
    try {
      r = await client.send(text);
    } catch {
      r = { stop: "guest_busy" };
    } finally {
      busy = false;
      clearTimeout(waiting.slow);
    }
    // Stopped: the question was not answered, so it goes back in the box (nothing the visitor wrote is lost).
    if (r.stop) {
      waiting.li.remove(); asked.remove();
      if (!box.value) box.value = text;
      // Nothing left in the chat: it is a new chat again, with its greeting and ideas.
      if (!thread.children.length) { thread.hidden = true; view?.classList.remove("talking"); named(""); }
      stop(r.stop);
      return;
    }
    await reveal(waiting.li, r.reply);
    if (r.last) line("orqestra", "That was the last free question. Log in or sign up for free to keep going.").classList.add("waiting");
  };
}

if (globalThis.document) startPage(globalThis.document, globalThis);
