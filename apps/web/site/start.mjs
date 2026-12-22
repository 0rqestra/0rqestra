// The start page's message box. Normally the message is not sent anywhere from here: it is carried to the app in window.name
// (kept on a same-origin navigation, never in a URL, cookie or request) and the app puts it in its message box, where
// the person sends it after signing in. The format is the app's (apps/desktop/src/ui/start-draft.mjs).
// When the server has guest chat on (config.js: guestChat, docs/gastlage-forslag.md), a visitor without an account gets a
// few short answers here instead (supabase/functions/guest-chat), and then a box that asks them to log in or sign up.
export const DRAFT_MARK = "orqestra-start-draft";
export const DRAFT_MAX = 8000;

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
  return {
    get turns() { return state.turns; },
    async send(text) {
      if (state.spent) return { stop: "guest_limit" };
      if (!state.guest) {
        const token = await turnstile().catch(() => null);
        if (!token) return { stop: "guest_check_failed" };
        const s = await post({ action: "start", turnstile: token });
        if (s.error) return { stop: ["guest_closed", "guest_check_failed", "guest_busy"].includes(s.error) ? s.error : "guest_limit" };
        state.guest = s.guest;
      }
      const turns = [...state.turns, { role: "user", content: text }];
      const r = await post({ action: "chat", guest: state.guest, messages: turns.slice(-5) });
      if (r.error) {
        if (r.error === "guest_expired") state.guest = null;
        if (r.error === "guest_limit") state.spent = true;
        save();
        return { stop: ["guest_limit", "guest_closed", "guest_busy"].includes(r.error) ? r.error : "guest_busy" };
      }
      state.turns = [...turns, { role: "assistant", content: String(r.reply ?? "") }];
      if (r.messages_left === 0) state.spent = true;
      save();
      return { reply: state.turns.at(-1).content, last: state.spent };
    },
  };
}

// Cloudflare Turnstile, loaded only when guest chat is on. Resolves with a token for one new guest.
function turnstileFor(doc, win, slot, siteKey) {
  return () => new Promise((resolve, reject) => {
    const render = () => {
      slot.hidden = false;
      win.turnstile.render(slot, { sitekey: siteKey, callback: (token) => { slot.hidden = true; resolve(token); }, "error-callback": () => reject(new Error("turnstile")), "expired-callback": () => reject(new Error("turnstile")) });
    };
    if (win.turnstile) return render();
    const script = doc.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = render;
    script.onerror = () => reject(new Error("turnstile"));
    doc.head.append(script);
  });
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
  const submit = settings?.siteKey ? guestChat(doc, win, form, box, settings) : go;
  form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
  for (const b of doc.querySelectorAll("[data-example]")) {
    b.addEventListener("click", () => { box.value = b.textContent.trim(); box.focus(); });
  }
}

function guestChat(doc, win, form, box, settings) {
  const view = form.closest(".chat-view");
  const thread = doc.querySelector("[data-thread]");
  const dialog = doc.querySelector("[data-limit]");
  const note = doc.querySelector("#start-note");
  if (note) note.textContent = "Try Orqestra without an account: a few short questions. Log in or sign up for free for more.";
  box.placeholder = "Ask anything";
  const client = guestClient({ fetch: win.fetch.bind(win), turnstile: turnstileFor(doc, win, doc.querySelector("[data-turnstile]"), settings.siteKey), storage: win.sessionStorage, publishableKey: win.__ORQESTRA_WEB__?.publishableKey });
  let last = "", busy = false;
  const line = (who, text) => {
    const li = doc.createElement("li");
    li.className = who === "user" ? "from-user" : "from-orqestra";
    li.textContent = text; // text only, never HTML
    thread.append(li);
    return li;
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
  for (const t of client.turns) line(t.role, t.content);
  if (client.turns.length) { thread.hidden = false; view?.classList.add("talking"); }
  return async () => {
    const text = box.value.replace(/\r\n?/g, "\n").trim().slice(0, 2000);
    if (!text || busy) return;
    busy = true; last = text; box.value = "";
    thread.hidden = false; view?.classList.add("talking");
    line("user", text);
    const waiting = thinking();
    const r = await client.send(text);
    busy = false;
    clearTimeout(waiting.slow);
    if (r.stop) { waiting.li.remove(); stop(r.stop); return; }
    await reveal(waiting.li, r.reply);
    if (r.last) line("orqestra", "That was the last free question. Log in or sign up for free to keep going.").classList.add("waiting");
  };
}

if (globalThis.document) startPage(globalThis.document, globalThis);
