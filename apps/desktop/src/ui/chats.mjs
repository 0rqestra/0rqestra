import { buildIntent, inlineVisualRequest, PROJECT_NEEDED } from '../main/visual-format.ts';
export { PROJECT_NEEDED };
import { parsePlan } from './live-chat.mjs';
// Several conversations per project, and "Ask anything" (a workspace for questions that belong to no
// project). The conversation open now keeps its messages in `project.messages`, as before, so the rest
// of the window is unchanged; the others wait in `project.chats`. Team, memory and files are the
// project's, shared by all its conversations.

export const GENERAL_ID = 'general';

// A long chat opens on its newest messages: App renders the last CHAT_WINDOW, and scrolling to the top (or the
// button there) renders CHAT_WINDOW earlier ones at a time. Measured 2026-12-23 in the web app: opening a chat with
// 300 messages took 150-170 ms, one with 60 took 64 ms. `saved` is {key, from} for the chat shown last.
export const CHAT_WINDOW = 60;
export function firstShownMessage(length, saved, key, size = CHAT_WINDOW) {
  if (saved && saved.key === key) return Math.max(0, Math.min(saved.from, length));
  return Math.max(0, length - size);
}
export const earlierStart = (from, size = CHAT_WINDOW) => Math.max(0, from - size);
// Which new elements in the message list ease in (App.jsx): the ones a new last message brought, in the same chat, and
// only a few (a message sent and the reply under it). Opening a chat, loading earlier messages or coming back from
// another page draws many at once, and those stay still.
export const ENTER_MAX = 3;
export function messagesEnter({ sameChat, lastChanged, fresh }) {
  return Boolean(sameChat && lastChanged && fresh > 0 && fresh <= ENTER_MAX);
}

// At most max characters, cut after a whole word when one ends late enough ("…with booking…", not "…with boo…").
export function clipTitle(text, max = 48) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space >= max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:–—-]+$/, '')}…`;
}

export function chatTitle(messages, fallback = 'New chat') {
  const first = (messages || []).find((m) => m.kind === 'user' && typeof m.text === 'string' && m.text.trim());
  return first ? clipTitle(first.text) : fallback;
}

// The goal of the chat's first plan ("A website for a padel club"), as a title, or null: a team run's goal, or the plan
// the Manager proposed. The web plans for the cloud, and a refused cloud start adds no team run to the chat.
export function planTitle(messages) {
  for (const m of messages || []) {
    const goal = m.kind === 'team' ? m.run?.goal
      : m.kind === 'assistant' ? (m.planning?.status === 'done' ? m.planning.plan?.goal : m.status === 'done' && String(m.text || '').includes('<orqestra-plan') ? parsePlan(m.text).plan?.goal : null)
      : null;
    if (typeof goal === 'string' && goal.trim()) return clipTitle(goal);
  }
  return null;
}

export function withChats(project, now = Date.now()) {
  if (Array.isArray(project.chats) && project.chatId) return project;
  return { ...project, chatId: 'c0', chats: [{ id: 'c0', title: chatTitle(project.messages, 'Chat'), updatedAt: now }] };
}

// The current conversation, put away with its messages and title.
function putAway(p, now) {
  return p.chats.map((c) => (c.id === p.chatId ? { ...c, title: c.named ? c.title : chatTitle(p.messages, c.title), messages: p.messages, updatedAt: p.messages.length ? now : c.updatedAt } : c));
}

// A chat without its messages: its title, workspace and other settings.
const withoutMessages = (chat) => { const meta = { ...chat }; delete meta.messages; return meta; };

export function switchChat(project, chatId, now = Date.now()) {
  const p = withChats(project, now);
  if (chatId === p.chatId) return p;
  const target = p.chats.find((c) => c.id === chatId);
  if (!target) return p;
  // An empty open conversation is not kept when moving to another one.
  const chats = (p.messages.length ? putAway(p, now) : p.chats.filter((c) => c.id !== p.chatId)).map((c) => (c.id === chatId ? withoutMessages(c) : c));
  return { ...p, chats, chatId, messages: target.messages || [] };
}

// A new, empty conversation (the current one is kept). An empty current conversation is reused.
export function startChat(project, chatId, now = Date.now()) {
  const p = withChats(project, now);
  if (!p.messages.length) return p;
  return { ...p, chats: [{ id: chatId, title: 'New chat', updatedAt: now }, ...putAway(p, now)], chatId, messages: [] };
}

export function removeChat(project, chatId, newId, now = Date.now()) {
  const p = withChats(project, now);
  if (chatId !== p.chatId) return { ...p, chats: p.chats.filter((c) => c.id !== chatId) };
  const rest = p.chats.filter((c) => c.id !== chatId).sort((a, b) => b.updatedAt - a.updatedAt);
  if (!rest.length) return { ...p, chats: [{ id: newId, title: 'New chat', updatedAt: now }], chatId: newId, messages: [] };
  const next = rest[0];
  return { ...p, chats: rest.map((c) => (c.id === next.id ? withoutMessages(c) : c)), chatId: next.id, messages: next.messages || [] };
}

// The conversations to list, the open one first, then the most recent.
export function chatList(project) {
  const p = withChats(project, 0);
  return p.chats
    // An empty open conversation is not listed; "New chat" stands for it.
    .filter((c) => c.id !== p.chatId || p.messages.length > 0)
    .map((c) => (c.id === p.chatId ? { id: c.id, title: c.named ? c.title : chatTitle(p.messages, c.title === 'Chat' || c.title === 'New chat' ? 'New chat' : c.title), current: true, updatedAt: Infinity } : { id: c.id, title: c.title, current: false, updatedAt: c.updatedAt }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

// A chat from New chat that nothing was sent in yet, and that is not pinned or named. It is not listed, as an empty
// conversation in Chats is not (chatList): the next New chat opens it again (App.jsx), so leaving one does not leave
// an empty "New chat" behind in Recent.
export function unsentChat(project) {
  return Boolean(project?.standaloneChat && project.autoTitle && !project.pinned && !(project.messages?.length));
}

// "Ask anything" exists once, first, with only its Manager: no team, so it answers rather than plans.
export function ensureGeneral(projects) {
  // "Ask anything" is called Chats now; a stored one keeps everything but the name.
  if ((projects || []).some((p) => p.id === GENERAL_ID)) return projects.some((p) => p.id === GENERAL_ID && p.name === 'Ask anything') ? projects.map((p) => (p.id === GENERAL_ID ? { ...p, name: 'Chats' } : p)) : projects;
  const general = { id: GENERAL_ID, name: 'Chats', kind: 'general', graph: { nodes: [{ id: 'manager', name: 'Manager', role: 'Manager', priority: 1, x: 410, y: 75, agent: null }], edges: [] }, messages: [] };
  return [general, ...(projects || [])];
}

export const isGeneral = (project) => project?.id === GENERAL_ID || project?.kind === 'general';

// Chats brought in from a file (chat-io.mjs), kept beside the open one.
export function addChats(project, chats, now = Date.now()) {
  const p = withChats(project, now);
  return { ...p, chats: [...p.chats, ...chats] };
}

// When a chat was last used: the moment you send a message in it (lastActive, in ms). Recent lists chats by it, as
// Claude and ChatGPT do, so a chat you go back to moves to the top. A reply, or a card the app adds, does not move it.
export function withActivity(before, after, now = Date.now()) {
  const lastSent = (messages) => (Array.isArray(messages) ? messages.findLast((m) => m?.kind === 'user')?.id : undefined);
  const sent = lastSent(after?.messages);
  return sent && sent !== lastSent(before?.messages) ? { ...after, lastActive: now } : after;
}

// Chats for Recent, the most recently used first. Chats not used since lastActive was added keep their order (the newest
// first), after the ones that have been.
export function byActivity(chats) {
  const at = (p) => (Number.isFinite(p?.lastActive) ? p.lastActive : 0);
  return chats.map((p, i) => [p, i]).sort((a, b) => at(b[0]) - at(a[0]) || b[1] - a[1]).map(([p]) => p);
}

// Recent as one list, the most recently used first: the chats from New chat (each a project of its own, by lastActive)
// and the conversations in Chats (the open one by when a message was last sent in Chats, the others by when they were
// put away). Before, every chat from New chat came first, so a conversation in Chats you went back to stayed below them.
// Rows that were never used keep their order, the chats from New chat first.
export function recentRows(chats, conversations, generalLastActive = 0) {
  const num = (v) => (Number.isFinite(v) ? v : 0);
  const rows = [
    ...byActivity(chats || []).map((p) => ({ kind: 'project', item: p, at: num(p?.lastActive) })),
    ...(conversations || []).map((c) => ({ kind: 'chat', item: c, at: c?.current ? num(generalLastActive) : num(c?.updatedAt) })),
  ];
  return rows.map((r, i) => [r, i]).sort((a, b) => b[0].at - a[0].at || a[1] - b[1]).map(([{ kind, item }]) => ({ kind, item }));
}

// A new standalone workspace receives a title from its first actual user message, and once more from its first team
// plan's goal, which says in a few words what the work is (like the short titles other chat apps give). autoNamed:
// the name is still the one taken from the message; a name the person chose is never replaced.
export function withAutoChatName(project) {
  if (project.autoTitle && project.messages?.some(m=>m.kind==='user'&&m.text?.trim())) return withAutoChatName({...project,name:chatTitle(project.messages),autoTitle:false,autoNamed:true});
  const goal = project.autoNamed ? planTitle(project.messages) : null;
  return goal ? {...project,name:goal,autoNamed:false} : project;
}

// A manually chosen title survives reopening and subsequent messages.
export function renameChat(project, chatId, title) {
  const clean=String(title||'').trim().slice(0,50);
  if (!clean) return project;
  const p=withChats(project);
  return {...p,chats:p.chats.map(c=>c.id===chatId?{...c,title:clean,named:true}:c)};
}

// Promotion in place (unified-conversation-plan §2): a conversation in Chats that needs a project (files, the team)
// becomes one, with the same id, history, attachments (kept by id, so nothing is copied) and title. Both halves
// change in one update of the stored projects, so a crash leaves the conversation in its old place or in its new
// one, never in neither. Returns { general, project } (null when the conversation is not there or is empty).
export const PROMOTED_NOTE = 'This conversation is now a project. Its files are kept in its own private folder, and the team works on it here.';
export function promoteChat(general, chatId, project, now = Date.now()) {
  const g = withChats(general, now);
  // A conversation that was never put away has no id yet: it is the open one.
  if (!chatId) chatId = g.chatId;
  const open = chatId === g.chatId;
  const stored = open ? null : g.chats.find((c) => c.id === chatId);
  if (!open && !stored) return null;
  const messages = open ? g.messages : stored.messages || [];
  if (!messages.length) return null;
  const meta = open ? g.chats.find((c) => c.id === chatId) || {} : stored;
  const title = meta.named ? meta.title : chatTitle(messages, meta.title || 'New project');
  const rest = removeChat(g, chatId, `c${now.toString(36)}`, now);
  return {
    general: rest,
    project: {
      ...project, name: String(title).slice(0, 50), messages: [...messages, { id: `promoted-${chatId}`, kind: 'teamInfo', infoType: 'team', text: PROMOTED_NOTE }],
      chatId, chats: [{ id: chatId, title, updatedAt: now, ...(meta.named ? { named: true } : {}) }], promotedFrom: { projectId: general.id, chatId, at: now },
      // Named from its first message: the first team plan's goal names it once more (withAutoChatName).
      ...(meta.named ? {} : { autoNamed: true }),
      ...(general.lead ? { lead: general.lead } : {}),
    },
  };
}

// A message in Chats that asks for something to be built (an app, a site, a program, a document by the team): the
// conversation becomes a project first, decided by code. A question about code, an explanation or a chart stays here.
const BUILD_VERBS = /(^|[^\p{L}])(bygg\p{L}*|build|skapa|create|make|gör|utveckla|develop|programmera|implement\p{L}*|koda)(?![\p{L}])/iu;
const BUILD_THINGS = /(^|[^\p{L}])(app\p{L}*|webbapp\p{L}*|webbplats\p{L}*|hemsida\p{L}*|website|web ?site|site|sajt\p{L}*|program\p{L}*|spel\p{L}*|game|system\p{L}*|tjänst\p{L}*|service|backend|frontend|api|databas\p{L}*|database|plugin|tillägg|extension|bot)(?![\p{L}])/iu;
// The window title counts the chats with an answer you have not read yet, as mail and chat apps do: "(2) Orqestra". It
// shows on the taskbar and in the window switcher while you work in another app.
// "(2) A website for a padel club – Orqestra": the chats with an unread answer, then the open chat, as ChatGPT and
// Claude name their tab. The taskbar and Alt+Tab show it, so the right window is easy to find.
export function windowTitle(name, unread = 0, chat = '') {
  const open = String(chat || '').trim();
  const title = open && open !== 'New chat' ? `${open} – ${name}` : name;
  return unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${title}` : title;
}

// The open chat's name: the conversation open in Chats, or the project or chat itself. Empty while nothing is said.
export function openChatName(project) {
  if (!project) return '';
  if (isGeneral(project)) return chatList(project).find((c) => c.current)?.title || '';
  return project.name || '';
}

// history: the chat's messages so far, so a follow-up ("lägg till en bana") to a product being talked about builds too.
// The decision is main's buildIntent (visual-format.ts), the same one the Manager's prompt and the visual blocks use.
export function needsProject(text, wantsTeam = () => false, history = []) {
  const t = String(text || '');
  const turns = (history || []).map((m) => ({ role: m.kind === 'user' || m.role === 'user' ? 'user' : 'assistant', text: m.text || '' }));
  return !inlineVisualRequest(t) && (wantsTeam(t) || buildIntent(t, { history: turns }).build || (BUILD_VERBS.test(t) && BUILD_THINGS.test(t)));
}

// ---- The message queue ---------------------------------------------------------------------------
// Like Claude's queue: what is written while Orqestra replies waits here and is sent in order once the reply is done.
// A queue belongs to one chat (queueKey), so a message never goes out in another chat than it was written in; a queue
// in a chat that is not open waits until it is, because a message is sent from the open chat. A reply that was stopped
// or failed sends nothing more: the waiting messages go back into the message box, so nothing is lost and nothing goes
// out that the person may no longer want.
export const QUEUE_MAX = 10;

export const queueKey = (project) => `${project?.id}:${project?.chatId || 'c0'}`;

export function enqueue(queue, key, item) {
  const list = Array.isArray(queue?.[key]) ? queue[key] : [];
  if (!item || typeof item.text !== 'string' || !item.text.trim() || list.length >= QUEUE_MAX) return queue || {};
  return { ...(queue || {}), [key]: [...list, item] };
}

export function withoutQueued(queue, key, itemId) {
  const list = Array.isArray(queue?.[key]) ? queue[key] : [];
  return { ...(queue || {}), [key]: list.filter((q) => q.id !== itemId) };
}

// What happens to a chat's queue now. `replying`: a reply is still under way. `last`: the newest Manager reply.
// `blocked`: why nothing can be sent yet, if so ('ask': an access question waits for an answer; 'no-ai': no AI is
// ready).
export function queueStep(list, { replying = false, last = null, blocked = null } = {}) {
  const items = Array.isArray(list) ? list : [];
  if (!items.length || replying) return { kind: 'wait' };
  if (blocked) return { kind: 'restore', items, why: blocked };
  if (last?.status === 'stopped' || last?.status === 'failed') return { kind: 'restore', items, why: last.status };
  return { kind: 'send', item: items[0], rest: items.slice(1) };
}

// The text a queue gives back to the message box: after what is already there, each message as its own paragraph.
export function restoredText(items, current = '') {
  const parts = [String(current || '').trim(), ...(Array.isArray(items) ? items : []).map((q) => String(q?.text || '').trim())].filter(Boolean);
  return parts.join('\n\n');
}

// The note that says why waiting messages are back in the message box.
export function restoreNote(why, count = 1) {
  const what = count === 1 ? 'Your waiting message is' : `Your ${count} waiting messages are`;
  if (why === 'stopped') return `Stopped. ${what} back in the message box.`;
  if (why === 'failed') return `The reply failed, so ${what.charAt(0).toLowerCase()}${what.slice(1)} back in the message box.`;
  if (why === 'ask') return `Answer the access question first. ${what} back in the message box.`;
  return `No AI is ready, so ${what.charAt(0).toLowerCase()}${what.slice(1)} back in the message box.`;
}

// Editing a sent message in place, as in ChatGPT and Claude: the bubble turns into a box, and Send asks again from there,
// so the reply after it is replaced. Only the last message the person typed, and only while everything after it is the
// Manager's plain reply. A plan that started or is being made, a team run, a message to one agent, a step the app sent
// by itself or a shared read-only message would vanish from the chat while its work goes on: for those, Edit keeps
// putting the text back in the message box.
export function rewritable(messages, id) {
  const list = Array.isArray(messages) ? messages : [];
  const at = list.findIndex((m) => m && m.id === id);
  const m = list[at];
  if (!m || m.kind !== 'user' || m.auto || m.to || m.chain || m.readOnly || m.requirements?.length) return false;
  return list.slice(at + 1).every((x) => x && x.kind === 'assistant' && !x.planStarted && !x.planning && !x.readOnly);
}

// What a rewrite sends: the messages before it as the history, and its attachments again. Null when it may not be rewritten.
export function rewriteFrom(messages, id) {
  if (!rewritable(messages, id)) return null;
  const at = messages.findIndex((m) => m && m.id === id);
  return { history: messages.slice(0, at), attachments: (messages[at].attachments || []).filter((a) => a && a.id) };
}

// A project named after its first message (withAutoChatName) is named after the new text when that message is rewritten,
// so the title does not keep a question that is no longer in the chat. A name the person chose, or a plan's goal, stays.
// (A conversation in Chats takes its title from its messages, so it follows by itself.) Null: the name stays.
export function nameAfterRewrite(project, id, text) {
  const messages = Array.isArray(project?.messages) ? project.messages : [];
  const first = messages.find((m) => m && m.kind === 'user' && typeof m.text === 'string' && m.text.trim());
  if (!project?.autoNamed || !first || first.id !== id || project.name !== chatTitle(messages) || !String(text || '').trim()) return null;
  return clipTitle(text);
}

// What still runs in a chat, for the Stop button in the message box (as in other AI chats, not on the cards in the chat):
// the reply being written, plans being written and team runs.
export function chatWork(messages, replyId = null) {
  const list = Array.isArray(messages) ? messages : [];
  const plans = list.filter((m) => m?.planning?.status === 'running' && m.planning.requestId).map((m) => m.planning.requestId);
  const runs = list.filter((m) => m?.kind === 'team' && m.run?.status === 'running' && m.run.id).map((m) => m.run.id);
  const reply = replyId || null;
  return { reply, plans, runs, any: Boolean(reply || plans.length || runs.length) };
}

// The Stop button's name: what it stops.
export function stopLabel(work) {
  if (work?.runs?.length) return 'Stop the work';
  if (work?.plans?.length) return 'Stop planning';
  return 'Stop the reply';
}


// Branch in new chat, as in ChatGPT: a new chat that holds the conversation up to one answer, so the person can go
// another way from there and keep this chat as it is. Only what was said is copied (the questions and the answers as
// they are shown, without their other versions), so the branch is a plain chat. An answer after a team's work began is
// not a branch point: the work, its files and its cards belong to the chat they were made in.
const TEAM_KINDS = new Set(['team', 'cloud', 'githubRepo', 'agentQuestion']);
const teamWork = (m) => TEAM_KINDS.has(m?.kind) || Boolean(m?.planStarted || m?.queued || m?.planning || m?.permission);

// The ids of the answers a chat can be branched at: its finished answers before any team work.
export function branchPoints(messages) {
  const ids = new Set();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (teamWork(m)) break;
    if (m?.kind === 'assistant' && m.status === 'done' && typeof m.text === 'string' && m.text.trim()) ids.add(m.id);
  }
  return ids;
}

// The new chat, built on `base` (App's empty project with its own id and team), or null when messageId is not a branch
// point. The copies get ids of their own from makeId; a note at the end says where the branch came from, and keeps the
// copied answer from starting a plan by itself (App starts the plan in a chat's last answer).
export function branchChat(project, messageId, base, makeId, now = Date.now()) {
  const messages = Array.isArray(project?.messages) ? project.messages : [];
  if (!base || !branchPoints(messages).has(messageId)) return null;
  const at = messages.findIndex((m) => m.id === messageId);
  const said = messages.slice(0, at + 1).filter((m) => m.kind === 'user' || m.kind === 'assistant').map((m) => {
    const copy = { ...m, id: makeId() };
    delete copy.versions;
    delete copy.version;
    return copy;
  });
  const name = clipTitle(openChatName(project) || chatTitle(messages, 'Chat'), 40);
  // The same AI answers in the branch: the chat's chosen agent, and the Manager's own AI if one was set.
  const lead = project.graph?.nodes?.find((n) => n.role === 'Manager')?.agent;
  const graph = lead && base.graph?.nodes ? { ...base.graph, nodes: base.graph.nodes.map((n) => (n.role === 'Manager' ? { ...n, agent: lead } : n)) } : base.graph;
  return {
    ...base, graph, name: `Branch · ${name}`, standaloneChat: true, lastActive: now,
    messages: [...said, { id: makeId(), kind: 'branchNote', from: { projectId: project.id, ...(isGeneral(project) && project.chatId ? { chatId: project.chatId } : {}), name }, at: now }],
    ...(project.chatAgent ? { chatAgent: project.chatAgent } : {}),
    ...(Array.isArray(project.memory) && project.memory.length ? { memory: project.memory } : {}),
  };
}

// A half-written message stays with its chat, as in ChatGPT and Claude. Switching chats puts the box's text away under
// the chat it was written in (a blank box leaves nothing) and gives back the new chat's own draft, or ''. Before, the
// text followed you into every chat, and Enter sent it in the wrong one.
export function swapDraft(drafts, from, text, to) {
  if (from !== to) {
    if (String(text ?? '').trim()) drafts.set(from, String(text));
    else drafts.delete(from);
  }
  const back = drafts.get(to) ?? '';
  drafts.delete(to);
  return back;
}
