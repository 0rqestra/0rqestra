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

// The models write Markdown. Shown as plain text, a reply read "### HTML" and "```html" (Philip, 30 December 2026), so
// an answer is split into paragraphs, headings, lists and code blocks and drawn with DOM nodes: text only, never HTML.
// A code block that is not closed yet (the answer still arriving) is shown as code all the same.
export function answerBlocks(text) {
  const blocks = [];
  let para = [], code = null, list = null;
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join("\n") });
    para = [];
    list = null;
  };
  for (const raw of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const fence = /^\s*(```|~~~)/.exec(raw);
    if (code) {
      if (fence) { blocks.push({ kind: "code", text: code.join("\n") }); code = null; } else code.push(raw);
      continue;
    }
    if (fence) { flush(); code = []; continue; }
    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(raw);
    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.+)$/.exec(raw);
    if (heading) { flush(); blocks.push({ kind: "h", text: heading[1] }); }
    else if (item) {
      if (para.length) { blocks.push({ kind: "p", text: para.join("\n") }); para = []; }
      const ordered = Boolean(item[2]);
      if (!list || list.ordered !== ordered) { list = { kind: "list", ordered, items: [] }; blocks.push(list); }
      list.items.push(item[3]);
    } else if (!raw.trim()) flush();
    else { list = null; para.push(raw); }
  }
  if (code) blocks.push({ kind: "code", text: code.join("\n") });
  flush();
  return blocks;
}

// **bold** and `code` inside a line, as elements; the rest stays text.
function inline(doc, parent, text) {
  for (const part of text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/)) {
    if (!part) continue;
    const bold = /^\*\*(.+)\*\*$/.exec(part), mono = /^`(.+)`$/.exec(part);
    if (bold || mono) {
      const e = doc.createElement(bold ? "strong" : "code");
      e.textContent = (bold ?? mono)[1];
      parent.append(e);
    } else parent.append(doc.createTextNode ? doc.createTextNode(part) : Object.assign(doc.createElement("span"), { textContent: part }));
  }
}

export function renderAnswer(doc, li, text) {
  if (li.replaceChildren) li.replaceChildren(); else li.textContent = "";
  for (const b of answerBlocks(text)) {
    if (b.kind === "code") {
      const pre = doc.createElement("pre"), c = doc.createElement("code");
      c.textContent = b.text;
      pre.append(c);
      li.append(pre);
    } else if (b.kind === "list") {
      const l = doc.createElement(b.ordered ? "ol" : "ul");
      for (const t of b.items) { const i = doc.createElement("li"); inline(doc, i, t); l.append(i); }
      li.append(l);
    } else {
      const e = doc.createElement(b.kind === "h" ? "strong" : "p");
      if (b.kind === "h") e.className = "answer-heading";
      inline(doc, e, b.text);
      li.append(e);
    }
  }
}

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
      // Which free model answered (a short id, for the tree), when the server says so.
      const model = TREE_MODELS.some((m) => m.free && m.id === r.model) ? r.model : null;
      return { reply: state.turns.at(-1).content, last: state.spent, ...(model ? { model } : {}) };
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

// ---- The team tree beside the chat ----------------------------------------------------------------------------------
// The app's team tree (apps/desktop/src/ui/ProjectTree.jsx, project-tree.mjs, tree.css) for a visitor who is not signed
// in: you, Orqestra and the AI boxes, the five that Orqestra uses and four more below, with the app's sizes, lines and
// colours (site-chat-tree.test.mjs keeps them the same as the app's). All nine are shown as they are in the app; a
// guest's question is answered by the simple free model chosen for guests (supabase/functions/guest-chat: GUEST_MODELS,
// the first, and the next only if it fails), marked `free` here. Only what really happens moves: the question goes to
// Orqestra, and the answer comes from the model that gave it, when the server says which (an older server does not).
export const TREE_MODELS = [
  ["claude", "Claude"], ["openai", "OpenAI"], ["gemini", "Gemini"], ["deepseek", "DeepSeek"], ["kimi", "Kimi"],
  ["mistral", "Mistral", true], ["grok", "Grok"], ["llama", "Llama", true], ["glm", "GLM", true],
].map(([id, name, free = false]) => ({ id, name, free }));
// The AIs' logos, the app's own (apps/desktop/src/ui/ai-logos.mjs: LobeHub Icons, MIT; a test keeps them the same).
// [one colour, url]: a one-colour logo takes the text colour, so it shows in light and dark mode.
export const TREE_LOGOS = {
  claude: [false, "data:image/svg+xml,%3Csvg viewBox=%220 0 24 24%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cpath d=%22M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z%22 fill=%22%23D97757%22 fill-rule=%22nonzero%22%3E%3C/path%3E%3C/svg%3E"],
  openai: [true, "data:image/svg+xml,%3Csvg fill=%22currentColor%22 fill-rule=%22evenodd%22 viewBox=%220 0 24 24%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cpath d=%22M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z%22%3E%3C/path%3E%3C/svg%3E"],
  gemini: [false, "data:image/svg+xml,%3Csvg viewBox=%220 0 24 24%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cpath d=%22M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z%22 fill=%22%233186FF%22%3E%3C/path%3E%3Cpath d=%22M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z%22 fill=%22url%28%23lobe-icons-gemini-0-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z%22 fill=%22url%28%23lobe-icons-gemini-1-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z%22 fill=%22url%28%23lobe-icons-gemini-2-_R_0_%29%22%3E%3C/path%3E%3Cdefs%3E%3ClinearGradient gradientUnits=%22userSpaceOnUse%22 id=%22lobe-icons-gemini-0-_R_0_%22 x1=%227%22 x2=%2211%22 y1=%2215.5%22 y2=%2212%22%3E%3Cstop stop-color=%22%2308B962%22%3E%3C/stop%3E%3Cstop offset=%221%22 stop-color=%22%2308B962%22 stop-opacity=%220%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient gradientUnits=%22userSpaceOnUse%22 id=%22lobe-icons-gemini-1-_R_0_%22 x1=%228%22 x2=%2211.5%22 y1=%225.5%22 y2=%2211%22%3E%3Cstop stop-color=%22%23F94543%22%3E%3C/stop%3E%3Cstop offset=%221%22 stop-color=%22%23F94543%22 stop-opacity=%220%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient gradientUnits=%22userSpaceOnUse%22 id=%22lobe-icons-gemini-2-_R_0_%22 x1=%223.5%22 x2=%2217.5%22 y1=%2213.5%22 y2=%2212%22%3E%3Cstop stop-color=%22%23FABC12%22%3E%3C/stop%3E%3Cstop offset=%22.46%22 stop-color=%22%23FABC12%22 stop-opacity=%220%22%3E%3C/stop%3E%3C/linearGradient%3E%3C/defs%3E%3C/svg%3E"],
  deepseek: [false, "data:image/svg+xml,%3Csvg viewBox=%220 0 24 24%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cpath d=%22M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z%22 fill=%22%234D6BFE%22%3E%3C/path%3E%3C/svg%3E"],
  kimi: [true, "data:image/svg+xml,%3Csvg viewBox=%220 0 24 24%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cpath d=%22M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z%22 fill=%22%231783FF%22%3E%3C/path%3E%3Cpath d=%22M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z%22 fill=%22currentColor%22%3E%3C/path%3E%3C/svg%3E"],
  mistral: [false, "data:image/svg+xml,%3Csvg viewBox=%220 0 24 24%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cpath d=%22M3.428 3.4h3.429v3.428H3.428V3.4zm13.714 0h3.43v3.428h-3.43V3.4z%22 fill=%22gold%22%3E%3C/path%3E%3Cpath d=%22M3.428 6.828h6.857v3.429H3.429V6.828zm10.286 0h6.857v3.429h-6.857V6.828z%22 fill=%22%23FFAF00%22%3E%3C/path%3E%3Cpath d=%22M3.428 10.258h17.144v3.428H3.428v-3.428z%22 fill=%22%23FF8205%22%3E%3C/path%3E%3Cpath d=%22M3.428 13.686h3.429v3.428H3.428v-3.428zm6.858 0h3.429v3.428h-3.429v-3.428zm6.856 0h3.43v3.428h-3.43v-3.428z%22 fill=%22%23FA500F%22%3E%3C/path%3E%3Cpath d=%22M0 17.114h10.286v3.429H0v-3.429zm13.714 0H24v3.429H13.714v-3.429z%22 fill=%22%23E10500%22%3E%3C/path%3E%3C/svg%3E"],
  grok: [true, "data:image/svg+xml,%3Csvg fill=%22currentColor%22 fill-rule=%22evenodd%22 viewBox=%220 0 24 24%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cpath d=%22M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815%22%3E%3C/path%3E%3C/svg%3E"],
  llama: [false, "data:image/svg+xml,%3Csvg viewBox=%220 0 24 24%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cpath d=%22M6.897 4h-.024l-.031 2.615h.022c1.715 0 3.046 1.357 5.94 6.246l.175.297.012.02 1.62-2.438-.012-.019a48.763 48.763 0 00-1.098-1.716 28.01 28.01 0 00-1.175-1.629C10.413 4.932 8.812 4 6.896 4z%22 fill=%22url%28%23lobe-icons-meta-0-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M6.873 4C4.95 4.01 3.247 5.258 2.02 7.17a4.352 4.352 0 00-.01.017l2.254 1.231.011-.017c.718-1.083 1.61-1.774 2.568-1.785h.021L6.896 4h-.023z%22 fill=%22url%28%23lobe-icons-meta-1-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M2.019 7.17l-.011.017C1.2 8.447.598 9.995.274 11.664l-.005.022 2.534.6.004-.022c.27-1.467.786-2.828 1.456-3.845l.011-.017L2.02 7.17z%22 fill=%22url%28%23lobe-icons-meta-2-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M2.807 12.264l-2.533-.6-.005.022c-.177.918-.267 1.851-.269 2.786v.023l2.598.233v-.023a12.591 12.591 0 01.21-2.44z%22 fill=%22url%28%23lobe-icons-meta-3-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M2.677 15.537a5.462 5.462 0 01-.079-.813v-.022L0 14.468v.024a8.89 8.89 0 00.146 1.652l2.535-.585a4.106 4.106 0 01-.004-.022z%22 fill=%22url%28%23lobe-icons-meta-4-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M3.27 16.89c-.284-.31-.484-.756-.589-1.328l-.004-.021-2.535.585.004.021c.192 1.01.568 1.85 1.106 2.487l.014.017 2.018-1.745a2.106 2.106 0 01-.015-.016z%22 fill=%22url%28%23lobe-icons-meta-5-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M10.78 9.654c-1.528 2.35-2.454 3.825-2.454 3.825-2.035 3.2-2.739 3.917-3.871 3.917a1.545 1.545 0 01-1.186-.508l-2.017 1.744.014.017C2.01 19.518 3.058 20 4.356 20c1.963 0 3.374-.928 5.884-5.33l1.766-3.13a41.283 41.283 0 00-1.227-1.886z%22 fill=%22%230082FB%22%3E%3C/path%3E%3Cpath d=%22M13.502 5.946l-.016.016c-.4.43-.786.908-1.16 1.416.378.483.768 1.024 1.175 1.63.48-.743.928-1.345 1.367-1.807l.016-.016-1.382-1.24z%22 fill=%22url%28%23lobe-icons-meta-6-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M20.918 5.713C19.853 4.633 18.583 4 17.225 4c-1.432 0-2.637.787-3.723 1.944l-.016.016 1.382 1.24.016-.017c.715-.747 1.408-1.12 2.176-1.12.826 0 1.6.39 2.27 1.075l.015.016 1.589-1.425-.016-.016z%22 fill=%22%230082FB%22%3E%3C/path%3E%3Cpath d=%22M23.998 14.125c-.06-3.467-1.27-6.566-3.064-8.396l-.016-.016-1.588 1.424.015.016c1.35 1.392 2.277 3.98 2.361 6.971v.023h2.292v-.022z%22 fill=%22url%28%23lobe-icons-meta-7-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M23.998 14.15v-.023h-2.292v.022c.004.14.006.282.006.424 0 .815-.121 1.474-.368 1.95l-.011.022 1.708 1.782.013-.02c.62-.96.946-2.293.946-3.91 0-.083 0-.165-.002-.247z%22 fill=%22url%28%23lobe-icons-meta-8-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M21.344 16.52l-.011.02c-.214.402-.519.67-.917.787l.778 2.462a3.493 3.493 0 00.438-.182 3.558 3.558 0 001.366-1.218l.044-.065.012-.02-1.71-1.784z%22 fill=%22url%28%23lobe-icons-meta-9-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M19.92 17.393c-.262 0-.492-.039-.718-.14l-.798 2.522c.449.153.927.222 1.46.222.492 0 .943-.073 1.352-.215l-.78-2.462c-.167.05-.341.075-.517.073z%22 fill=%22url%28%23lobe-icons-meta-10-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M18.323 16.534l-.014-.017-1.836 1.914.016.017c.637.682 1.246 1.105 1.937 1.337l.797-2.52c-.291-.125-.573-.353-.9-.731z%22 fill=%22url%28%23lobe-icons-meta-11-_R_0_%29%22%3E%3C/path%3E%3Cpath d=%22M18.309 16.515c-.55-.642-1.232-1.712-2.303-3.44l-1.396-2.336-.011-.02-1.62 2.438.012.02.989 1.668c.959 1.61 1.74 2.774 2.493 3.585l.016.016 1.834-1.914a2.353 2.353 0 01-.014-.017z%22 fill=%22url%28%23lobe-icons-meta-12-_R_0_%29%22%3E%3C/path%3E%3Cdefs%3E%3ClinearGradient id=%22lobe-icons-meta-0-_R_0_%22 x1=%2275.897%25%22 x2=%2226.312%25%22 y1=%2289.199%25%22 y2=%2212.194%25%22%3E%3Cstop offset=%22.06%25%22 stop-color=%22%230867DF%22%3E%3C/stop%3E%3Cstop offset=%2245.39%25%22 stop-color=%22%230668E1%22%3E%3C/stop%3E%3Cstop offset=%2285.91%25%22 stop-color=%22%230064E0%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-1-_R_0_%22 x1=%2221.67%25%22 x2=%2297.068%25%22 y1=%2275.874%25%22 y2=%2223.985%25%22%3E%3Cstop offset=%2213.23%25%22 stop-color=%22%230064DF%22%3E%3C/stop%3E%3Cstop offset=%2299.88%25%22 stop-color=%22%230064E0%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-2-_R_0_%22 x1=%2238.263%25%22 x2=%2260.895%25%22 y1=%2289.127%25%22 y2=%2216.131%25%22%3E%3Cstop offset=%221.47%25%22 stop-color=%22%230072EC%22%3E%3C/stop%3E%3Cstop offset=%2268.81%25%22 stop-color=%22%230064DF%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-3-_R_0_%22 x1=%2247.032%25%22 x2=%2252.15%25%22 y1=%2290.19%25%22 y2=%2215.745%25%22%3E%3Cstop offset=%227.31%25%22 stop-color=%22%23007CF6%22%3E%3C/stop%3E%3Cstop offset=%2299.43%25%22 stop-color=%22%230072EC%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-4-_R_0_%22 x1=%2252.155%25%22 x2=%2247.591%25%22 y1=%2258.301%25%22 y2=%2237.004%25%22%3E%3Cstop offset=%227.31%25%22 stop-color=%22%23007FF9%22%3E%3C/stop%3E%3Cstop offset=%22100%25%22 stop-color=%22%23007CF6%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-5-_R_0_%22 x1=%2237.689%25%22 x2=%2261.961%25%22 y1=%2212.502%25%22 y2=%2263.624%25%22%3E%3Cstop offset=%227.31%25%22 stop-color=%22%23007FF9%22%3E%3C/stop%3E%3Cstop offset=%22100%25%22 stop-color=%22%230082FB%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-6-_R_0_%22 x1=%2234.808%25%22 x2=%2262.313%25%22 y1=%2268.859%25%22 y2=%2223.174%25%22%3E%3Cstop offset=%2227.99%25%22 stop-color=%22%23007FF8%22%3E%3C/stop%3E%3Cstop offset=%2291.41%25%22 stop-color=%22%230082FB%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-7-_R_0_%22 x1=%2243.762%25%22 x2=%2257.602%25%22 y1=%226.235%25%22 y2=%2298.514%25%22%3E%3Cstop offset=%220%25%22 stop-color=%22%230082FB%22%3E%3C/stop%3E%3Cstop offset=%2299.95%25%22 stop-color=%22%230081FA%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-8-_R_0_%22 x1=%2260.055%25%22 x2=%2239.88%25%22 y1=%224.661%25%22 y2=%2269.077%25%22%3E%3Cstop offset=%226.19%25%22 stop-color=%22%230081FA%22%3E%3C/stop%3E%3Cstop offset=%22100%25%22 stop-color=%22%230080F9%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-9-_R_0_%22 x1=%2230.282%25%22 x2=%2261.081%25%22 y1=%2259.32%25%22 y2=%2233.244%25%22%3E%3Cstop offset=%220%25%22 stop-color=%22%23027AF3%22%3E%3C/stop%3E%3Cstop offset=%22100%25%22 stop-color=%22%230080F9%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-10-_R_0_%22 x1=%2220.433%25%22 x2=%2282.112%25%22 y1=%2250.001%25%22 y2=%2250.001%25%22%3E%3Cstop offset=%220%25%22 stop-color=%22%230377EF%22%3E%3C/stop%3E%3Cstop offset=%2299.94%25%22 stop-color=%22%230279F1%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-11-_R_0_%22 x1=%2240.303%25%22 x2=%2272.394%25%22 y1=%2235.298%25%22 y2=%2257.811%25%22%3E%3Cstop offset=%22.19%25%22 stop-color=%22%230471E9%22%3E%3C/stop%3E%3Cstop offset=%22100%25%22 stop-color=%22%230377EF%22%3E%3C/stop%3E%3C/linearGradient%3E%3ClinearGradient id=%22lobe-icons-meta-12-_R_0_%22 x1=%2232.254%25%22 x2=%2268.003%25%22 y1=%2219.719%25%22 y2=%2284.908%25%22%3E%3Cstop offset=%2227.65%25%22 stop-color=%22%230867DF%22%3E%3C/stop%3E%3Cstop offset=%22100%25%22 stop-color=%22%230471E9%22%3E%3C/stop%3E%3C/linearGradient%3E%3C/defs%3E%3C/svg%3E"],
  glm: [true, "data:image/svg+xml,%3Csvg fill=%22currentColor%22 fill-rule=%22evenodd%22 viewBox=%220 0 24 24%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cpath d=%22M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z%22%3E%3C/path%3E%3C/svg%3E"],
};

// The app's geometry (project-tree.mjs: WORLD, BOX, COMPACT, familyPositions, pathBetween and the bounds): a world 1440
// wide that the camera scales into the panel. compact: the smaller AI boxes the app shows in a panel under 1100 px.
const WORLD = { mid: 720, PEOPLE: 56, ORQ: 152, RAIL: 238, ROW1: 300, ROW2: 372, COL: 196 };
const BOX = { person: { w: 168, h: 44 }, orq: { w: 216, h: 52 }, fam: { w: 150, h: 46 } };
const COMPACT = { COL: 132, famW: 120 };
export function treeLayout({ compact = false } = {}) {
  const { mid, PEOPLE, ORQ, RAIL, ROW1, ROW2 } = WORLD;
  const col = compact ? COMPACT.COL : WORLD.COL;
  const size = { ...BOX, fam: { ...BOX.fam, w: compact ? COMPACT.famW : BOX.fam.w } };
  const pos = { you: { x: mid, y: PEOPLE }, orq: { x: mid, y: ORQ } };
  const kinds = { you: "person", orq: "orq" };
  // Five on the top row and the rest below, each row centred.
  [TREE_MODELS.slice(0, 5), TREE_MODELS.slice(5)].forEach((row, r) => row.forEach((m, c) => {
    pos[`fam:${m.id}`] = { x: mid + (c - (row.length - 1) / 2) * col, y: r ? ROW2 : ROW1 };
    kinds[`fam:${m.id}`] = "fam";
  }));
  const f = (n) => Math.round(n * 10) / 10;
  const half = (id) => size[kinds[id]].h / 2;
  const o = pos.orq, a = pos.you, y1 = a.y + half("you"), y2 = o.y - half("orq"), m = (y1 + y2) / 2;
  // You to Orqestra: the app's soft curve, straight here because the two stand one above the other.
  const edges = [{ from: "you", to: "orq", kind: "quiet", d: `M ${f(a.x)} ${f(y1)} V ${f(y1)} C ${f(a.x)} ${f(m)}, ${f(o.x)} ${f(m)}, ${f(o.x)} ${f(y2)}` }];
  // Orqestra to each AI: down to the rail, along it and down into the box, with rounded corners.
  for (const ai of TREE_MODELS) {
    const id = `fam:${ai.id}`, b = pos[id], y0 = o.y + half("orq"), top = b.y - half(id), r = 10, s = Math.sign(b.x - o.x);
    const d = Math.abs(b.x - o.x) < 1 ? `M ${f(o.x)} ${f(y0)} V ${f(top)}`
      : `M ${f(o.x)} ${f(y0)} V ${f(RAIL - r)} Q ${f(o.x)} ${f(RAIL)} ${f(o.x + s * r)} ${f(RAIL)} H ${f(b.x - s * r)} Q ${f(b.x)} ${f(RAIL)} ${f(b.x)} ${f(RAIL + r)} V ${f(top)}`;
    edges.push({ from: "orq", to: id, kind: "rail", d });
  }
  const ids = Object.keys(pos);
  const xs = ids.flatMap((id) => [pos[id].x - size[kinds[id]].w / 2, pos[id].x + size[kinds[id]].w / 2]);
  const ys = ids.flatMap((id) => [pos[id].y - half(id), pos[id].y + half(id)]);
  const bounds = { x: Math.min(...xs) - 24, y: Math.min(...ys) - 24, w: Math.max(...xs) - Math.min(...xs) + 48, h: Math.max(...ys) - Math.min(...ys) + 48 };
  return { pos, kinds, edges, bounds, compact };
}

// The app's camera for a panel w × h (ProjectTree.jsx: fit): the whole tree, at most a little larger than life.
export function treeCamera(w, h, bounds) {
  const z = Math.max(0.25, Math.min((w - 16) / bounds.w, (h - 56) / bounds.h, 1.15));
  return { z, x: w / 2 - (bounds.x + bounds.w / 2) * z, y: 12 - bounds.y * z };
}

// What the tree shows at each step of a guest chat, as the app shows a chat with Orqestra (project-tree.mjs:
// treeLights). phase: "idle"; "asked" (the question is with Orqestra; "slow" after a while); "answering" (the answer
// appears, from `model`, the free model that gave it when the server said); "stopped" (the free questions are used up or
// chat is paused, and Orqestra waits for the visitor to log in). A light: [from, to, tone, kind] along one line.
export function treeView({ phase = "idle", model = null } = {}) {
  const asked = phase === "asked" || phase === "slow";
  const by = TREE_MODELS.find((m) => m.free && m.id === model)?.id ?? null;
  const question = ["you", "orq", "g", "stream"];
  return {
    orq: { line: { asked: "Thinking", slow: "Still thinking", answering: "Answering", stopped: "Waiting for you" }[phase] ?? "Ready", thinking: asked, busy: asked || phase === "answering", waiting: phase === "stopped" },
    asked: phase === "stopped",
    used: phase === "answering" ? by : null,
    lights: asked ? [question] : phase === "answering" ? [question, ...(by ? [["orq", `fam:${by}`, "v", "stream"]] : [])] : phase === "stopped" ? [["you", "orq", "g", "ask"]] : [],
  };
}

const SVG_NS = "http://www.w3.org/2000/svg";
// An AI's logo as the app draws it (AddAI.jsx: AiLogo): a one-colour logo is a mask in the text colour.
function aiLogo(doc, id, px) {
  const [mono, url] = TREE_LOGOS[id];
  const logo = doc.createElement(mono ? "span" : "img");
  logo.className = mono ? "ai-logo ai-logo-mono" : "ai-logo";
  if (mono) for (const [k, v] of [["width", `${px}px`], ["height", `${px}px`], ["-webkit-mask-image", `url("${url}")`], ["mask-image", `url("${url}")`]]) logo.style.setProperty(k, v);
  else Object.assign(logo, { width: px, height: px, alt: "", src: url });
  logo.setAttribute("aria-hidden", "true");
  return logo;
}
// Orqestra's mark, as the app draws it in the tree.
const ORQ_MARK = '<svg width="30" height="30" viewBox="0 0 1024 1024" aria-hidden="true"><defs><linearGradient id="orq-mark-tile" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#212125"/><stop offset="1" stop-color="#111114"/></linearGradient></defs><rect x="8" y="8" width="1008" height="1008" rx="240" fill="url(#orq-mark-tile)"/><rect x="20" y="20" width="984" height="984" rx="228" fill="none" stroke="#fff" stroke-opacity="0.1" stroke-width="24"/><rect x="156" y="186" width="712" height="428" rx="130" fill="#27272c" stroke="#d4d4d8" stroke-width="72"/><circle cx="378" cy="410" r="84" fill="#fff"/><circle cx="646" cy="410" r="84" fill="#fff"/><g fill="#8861ed" stroke="#8861ed" stroke-width="24" stroke-linejoin="round"><path d="M332 724 L468 784 L468 828 L332 888 Z"/><path d="M692 724 L556 784 L556 828 L692 888 Z"/><rect x="484" y="764" width="56" height="84" rx="14"/></g></svg>';

// Builds the tree in the panel beside the chat ([data-tree]) and returns { show(view) }, or null without one. It fits
// the panel as the app's does, until the visitor zooms or drags it; Fit brings the whole tree back.
export function chatTree(doc, win) {
  const panel = doc.querySelector("[data-tree]");
  const view = panel?.closest?.(".chat-view");
  if (!panel || !view) return null;
  const el = (tag, cls = "", text = "") => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const stage = el("div", "project-tree");
  const world = el("div", "pt-world");
  // The picture is one image for a screen reader. The zoom buttons sit beside it, not in it: an image's insides are
  // hidden from a screen reader, so a button there could be reached with Tab but would have no name.
  world.setAttribute("role", "img");
  world.setAttribute("aria-label", "Your team: you, Orqestra and nine AI models. A guest's question is answered by a simple free model; log in to have the whole team build it.");
  world.style.width = "1440px";
  const lines = doc.createElementNS(SVG_NS, "svg");
  for (const [k, v] of [["class", "pt-edges"], ["width", "1440"], ["height", "2000"], ["aria-hidden", "true"]]) lines.setAttribute(k, v);
  world.append(lines);
  const boxes = {};
  const node = (id, cls, icon, name, line, title) => {
    const n = el("div", "pt-node"), b = el("div", `pt-box ${cls}`), text = el("span", "pt-text");
    b.title = title;
    // As in the app, a box without a line shows its name alone.
    const sub = el("span", "pt-line", line);
    sub.hidden = !line;
    text.append(el("span", "pt-name", name), sub);
    b.append(icon, text);
    n.append(b);
    world.append(n);
    boxes[id] = { n, b, icon, line: text.lastChild };
  };
  const avatar = el("span", "pt-ic pt-avatar", "G");
  avatar.setAttribute("aria-hidden", "true");
  node("you", "pt-person", avatar, "Guest", "You", "Guest · You");
  const mark = el("span", "pt-ic pt-mark");
  mark.innerHTML = ORQ_MARK; // a constant: never anything a visitor wrote
  node("orq", "pt-orq", mark, "Orqestra", "Ready", "Orqestra");
  for (const ai of TREE_MODELS) {
    const icon = el("span", "pt-ic");
    icon.append(aiLogo(doc, ai.id, 17));
    node(`fam:${ai.id}`, "pt-fam", icon, ai.name, "", ai.name);
  }
  const zoom = el("div", "pt-zoom");
  zoom.setAttribute("role", "group");
  zoom.setAttribute("aria-label", "Zoom");
  const zoomOut = el("button", "", "−"), size = el("span"), zoomIn = el("button", "", "+"), fit = el("button", "pt-fit", "Fit");
  for (const [b, label] of [[zoomOut, "Zoom out"], [zoomIn, "Zoom in"], [fit, "Fit the whole tree in the panel"]]) { b.type = "button"; b.title = label; }
  zoomOut.setAttribute("aria-label", "Zoom out");
  zoomIn.setAttribute("aria-label", "Zoom in");
  zoom.append(zoomOut, size, zoomIn, fit);
  stage.append(world, zoom);
  panel.append(stage);
  panel.hidden = false;
  view.classList.add("with-tree");

  let layout = null, cam = { x: 0, y: 0, z: 1 }, moved = false, shown = treeView();
  const path = (cls, d) => { const p = doc.createElementNS(SVG_NS, "path"); p.setAttribute("class", cls); p.setAttribute("d", d); p.setAttribute("pathLength", "100"); return p; };
  const edge = (from, to) => layout.edges.find((e) => e.from === from && e.to === to);
  const draw = () => lines.replaceChildren(...layout.edges.map((e) => path(`pt-edge ${e.kind}`, e.d)), ...shown.lights.map(([from, to, tone, kind]) => path(`pt-light ${tone} is-${kind}`, edge(from, to).d)));
  const aim = () => { world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`; size.textContent = `${Math.round(cam.z * 100)}%`; };
  const place = (force = false) => {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    if (!layout || layout.compact !== w < 1100) {
      layout = treeLayout({ compact: w < 1100 });
      stage.classList.toggle("is-compact", layout.compact);
      for (const [id, p] of Object.entries(layout.pos)) Object.assign(boxes[id].n.style, { left: `${p.x}px`, top: `${p.y}px` });
      draw();
    }
    if (moved && !force) return;
    moved = false;
    cam = treeCamera(w, h, layout.bounds);
    aim();
  };
  // The buttons zoom about the middle of the panel.
  const zoomBy = (factor) => {
    const cx = stage.clientWidth / 2, cy = stage.clientHeight / 2, z = Math.max(0.25, Math.min(2.2, cam.z * factor));
    cam = { z, x: cx - ((cx - cam.x) / cam.z) * z, y: cy - ((cy - cam.y) / cam.z) * z };
    moved = true;
    aim();
  };
  zoomOut.addEventListener("click", () => zoomBy(1 / 1.2));
  zoomIn.addEventListener("click", () => zoomBy(1.2));
  fit.addEventListener("click", () => place(true));
  // Dragging the background moves the tree.
  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || zoom.contains(e.target)) return;
    const from = { x: e.clientX, y: e.clientY, cam };
    stage.classList.add("is-dragging");
    stage.setPointerCapture?.(e.pointerId);
    const move = (m) => { cam = { ...from.cam, x: from.cam.x + m.clientX - from.x, y: from.cam.y + m.clientY - from.y }; moved = true; aim(); };
    const up = () => { stage.classList.remove("is-dragging"); for (const [t, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) stage.removeEventListener(t, f); };
    for (const [t, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) stage.addEventListener(t, f);
  });
  place();
  if (win.ResizeObserver) new win.ResizeObserver(() => place()).observe(stage);
  return {
    show(next) {
      shown = next;
      const { orq, you } = boxes;
      orq.b.classList.toggle("is-thinking", next.orq.thinking);
      orq.b.classList.toggle("is-busy", next.orq.busy);
      orq.b.classList.toggle("is-waiting", next.orq.waiting);
      orq.line.textContent = next.orq.line;
      if (next.orq.thinking) { const dots = el("span", "pt-think"); dots.setAttribute("aria-hidden", "true"); dots.append(el("i"), el("i"), el("i")); orq.line.append(dots); }
      you.b.classList.toggle("is-asked", next.asked);
      you.icon.querySelector(".pt-asked")?.remove();
      if (next.asked) you.icon.append(el("i", "pt-asked", "?"));
      for (const ai of TREE_MODELS) {
        const box = boxes[`fam:${ai.id}`], on = next.used === ai.id;
        box.b.classList.toggle("is-used", on);
        box.line.textContent = on ? "Answering" : "";
        box.line.hidden = !on;
      }
      if (layout) draw();
    },
  };
}

// The greeting above an empty chat, the app's (live-chat.mjs: greeting) without a name.
export function greeting(hour = new Date().getHours()) {
  return hour < 5 ? "Up late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

// The Team button (shown only where the tree does not fit beside the chat, site.css): the tree in the chat's place, and
// back. Without a tree panel it stays hidden.
export function treeToggle(doc) {
  const button = doc.querySelector("[data-tree-toggle]");
  const view = doc.querySelector(".chat-view");
  if (!button || !view || !doc.querySelector("[data-tree]")) return null;
  button.hidden = false;
  const show = (on) => {
    view.classList.toggle("show-tree", on);
    button.setAttribute("aria-pressed", String(on));
    button.textContent = on ? "Chat" : "Team";
  };
  button.addEventListener("click", () => show(!view.classList.contains("show-tree")));
  return show;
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
  // The tree shows whether or not guest chat is on; only guest chat makes it move.
  const tree = chatTree(doc, win);
  treeToggle(doc);
  const submit = settings?.siteKey ? guestChat(doc, win, form, box, settings, null, tree) : go;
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

// tree: what shows each step beside the chat (chatTree; null when the page has no panel for it).
export function guestChat(doc, win, form, box, settings, client = null, tree = null) {
  const view = form.closest(".chat-view");
  const thread = doc.querySelector("[data-thread]");
  // For screen readers. The thread is not a live region: it would read the answer from the start again for every few
  // words that arrive. This line says what happens instead, and then the whole answer once.
  const said = doc.querySelector("[data-said]");
  const say = (text) => { if (said) said.textContent = text; };
  const dialog = doc.querySelector("[data-limit]");
  const note = doc.querySelector("#start-note");
  if (note) note.textContent = "Pick an idea or ask anything. Guests get a few short answers from a free model; log in to have a team of AI agents build it.";
  client ??= guestClient({ fetch: win.fetch.bind(win), turnstile: turnstileFor(doc, win, doc.querySelector("[data-turnstile]"), settings.siteKey), storage: win.sessionStorage, publishableKey: win.__ORQESTRA_WEB__?.publishableKey });
  let last = "", busy = false;
  const step = (phase, model = null) => tree?.show(treeView({ phase, model }));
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
    say("Orqestra is thinking");
    const slow = setTimeout(() => { label.textContent = "Still thinking"; say("Still thinking"); step("slow"); }, 8000);
    return { li, slow };
  };
  // The answer appears a few words at a time (at once with reduced motion), drawn as paragraphs, lists and code
  // (renderAnswer). Text only, never HTML.
  const reveal = async (li, reply) => {
    li.classList.remove("thinking");
    li.removeAttribute("aria-label");
    const words = reply.split(/(\s+)/);
    if (calm || words.length < 4) { renderAnswer(doc, li, reply); follow(li); say(reply); return; }
    for (let i = 0; i < words.length; i += 6) {
      renderAnswer(doc, li, words.slice(0, i + 6).join(""));
      await new Promise((r) => win.requestAnimationFrame ? win.requestAnimationFrame(() => r()) : setTimeout(r, 16));
    }
    follow(li);
    say(reply);
  };
  const stop = (reason) => {
    const [title, text] = stopFor(reason);
    doc.querySelector("[data-limit-title]").textContent = title;
    doc.querySelector("[data-limit-text]").textContent = text;
    // Focus the heading, not the first link: the Enter that sent the message must not also follow "Log in".
    if (!dialog.open) { dialog.showModal(); doc.querySelector("[data-limit-title]")?.focus(); }
    step("stopped");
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
  for (const t of client.turns) { const li = line(t.role, t.role === "user" ? t.content : ""); if (t.role !== "user") renderAnswer(doc, li, t.content); }
  if (client.turns.length) { thread.hidden = false; view?.classList.add("talking"); named(client.turns.find((t) => t.role === "user")?.content ?? ""); }
  return async () => {
    const text = box.value.replace(/\r\n?/g, "\n").trim().slice(0, 2000);
    if (!text || busy) return;
    busy = true; last = text; box.value = "";
    if (!thread.children.length) named(text);
    thread.hidden = false; view?.classList.add("talking");
    const asked = line("user", text);
    const waiting = thinking();
    step("asked");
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
      waiting.li.remove(); asked.remove(); say("");
      if (!box.value) box.value = text;
      // Nothing left in the chat: it is a new chat again, with its greeting and ideas.
      if (!thread.children.length) { thread.hidden = true; view?.classList.remove("talking"); named(""); }
      stop(r.stop);
      return;
    }
    step("answering", r.model);
    await reveal(waiting.li, r.reply);
    const ai = TREE_MODELS.find((m) => m.free && m.id === r.model);
    if (ai) {
      const who = doc.createElement("span");
      who.className = "who";
      const name = doc.createElement("span");
      name.textContent = `${ai.name} · Free`;
      who.append(aiLogo(doc, ai.id, 13), name);
      waiting.li.append(who);
    }
    if (r.last) line("orqestra", "That was the last free question. Log in or sign up for free to keep going.").classList.add("waiting");
    // The light stays a moment after a short answer, so it is seen; then the tree is ready for the next question.
    setTimeout(() => { if (!busy) step(r.last ? "stopped" : "idle", r.model); }, 1400);
  };
}

if (globalThis.document) startPage(globalThis.document, globalThis);
