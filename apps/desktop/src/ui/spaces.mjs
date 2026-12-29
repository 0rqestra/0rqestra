// Workspaces, chat tabs and messages in chats that are not open. A project keeps its open chat in
// `project.messages` and the others in `project.chats[].messages` (chats.mjs). Replies and team runs go on
// in a chat after the person leaves it, so everything that changes a message finds it in whichever chat it is.
// A workspace is only a label on chats: no folder, repository or server of its own.
import { chatTitle, switchChat, withChats } from './chats.mjs';

export const DEFAULT_SPACE = 'general';
export const SPACE_NAME_MAX = 40;
export const SPACES_MAX = 30;

const cleanName = (name) => String(name || '').replace(/\s+/g, ' ').trim().slice(0, SPACE_NAME_MAX);

// ---- Workspaces ----------------------------------------------------------------------------------

// General first (it always exists and cannot be renamed or removed), then the project's own in its order.
export function spacesOf(project) {
  return [{ id: DEFAULT_SPACE, name: 'General', fixed: true }, ...(Array.isArray(project?.spaces) ? project.spaces : [])];
}

export function createSpace(project, id, name) {
  const clean = cleanName(name);
  const list = Array.isArray(project.spaces) ? project.spaces : [];
  if (!clean || !id || id === DEFAULT_SPACE || list.length >= SPACES_MAX || list.some((s) => s.id === id)) return project;
  return { ...project, spaces: [...list, { id, name: clean }] };
}

const patchSpace = (project, id, fn) => {
  const list = Array.isArray(project.spaces) ? project.spaces : [];
  return list.some((s) => s.id === id) ? { ...project, spaces: list.map((s) => (s.id === id ? fn(s) : s)) } : project;
};

export function renameSpace(project, id, name) {
  const clean = cleanName(name);
  return clean ? patchSpace(project, id, (s) => ({ ...s, name: clean })) : project;
}

// An archived workspace is hidden; its chats are shown under General until it is restored.
export const archiveSpace = (project, id, archived = true) => patchSpace(project, id, (s) => ({ ...s, archived: Boolean(archived) }));

export function moveSpace(project, id, delta) {
  const list = Array.isArray(project.spaces) ? [...project.spaces] : [];
  const from = list.findIndex((s) => s.id === id);
  const to = Math.max(0, Math.min(list.length - 1, from + delta));
  if (from < 0 || to === from) return project;
  const [space] = list.splice(from, 1);
  list.splice(to, 0, space);
  return { ...project, spaces: list };
}

export function spaceIdOf(project, chat) {
  const space = spacesOf(project).find((s) => s.id === chat?.spaceId);
  return space && !space.archived ? space.id : DEFAULT_SPACE;
}

// ---- Chats ---------------------------------------------------------------------------------------

// Every chat with its messages, the open one included.
export function allChats(project) {
  const p = withChats(project, 0);
  return p.chats.map((c) => {
    const current = c.id === p.chatId;
    const messages = (current ? p.messages : c.messages) || [];
    const title = c.named ? c.title : chatTitle(messages, c.title === 'Chat' ? 'New chat' : c.title);
    return { ...c, messages, title, current, spaceId: spaceIdOf(p, c) };
  });
}

export function messagesOf(project, chatId) {
  if (!chatId || chatId === (project.chatId || 'c0')) return project.messages || [];
  return project.chats?.find((c) => c.id === chatId)?.messages || [];
}

// The chat that holds a message, or null.
export function chatOfMessage(project, messageId) {
  if (project.messages?.some((m) => m.id === messageId)) return project.chatId || 'c0';
  return project.chats?.find((c) => c.id !== project.chatId && c.messages?.some((m) => m.id === messageId))?.id ?? null;
}

// The project with fn applied to one chat's messages. A chat that is gone is left gone.
export function mapChatMessages(project, chatId, fn, now = Date.now()) {
  if (!chatId || chatId === (project.chatId || 'c0')) return { ...project, messages: fn(project.messages || []) };
  if (!project.chats?.some((c) => c.id === chatId)) return project;
  return { ...project, chats: project.chats.map((c) => (c.id === chatId ? { ...c, messages: fn(c.messages || []), updatedAt: now } : c)) };
}

export function mapMessage(project, messageId, fn) {
  const chatId = chatOfMessage(project, messageId);
  return chatId ? mapChatMessages(project, chatId, (messages) => messages.map((m) => (m.id === messageId ? fn(m) : m))) : project;
}

// Applies fn to the messages of every chat (after a restart, to settle what could not continue).
export function mapAllChats(project, fn) {
  const next = { ...project, messages: fn(project.messages || []) };
  if (Array.isArray(project.chats)) next.chats = project.chats.map((c) => (c.id !== project.chatId && c.messages ? { ...c, messages: fn(c.messages) } : c));
  return next;
}

export function setChatMeta(project, chatId, patch) {
  const p = withChats(project);
  return { ...p, chats: p.chats.map((c) => (c.id === chatId ? { ...c, ...patch } : c)) };
}

export const chatMeta = (project, chatId = project.chatId) => project.chats?.find((c) => c.id === chatId) || null;

export function moveChat(project, chatId, spaceId) {
  if (!spacesOf(project).some((s) => s.id === spaceId && !s.archived)) return project;
  return setChatMeta(project, chatId, { spaceId });
}

// ---- Tabs ----------------------------------------------------------------------------------------
// The chats open as tabs. Closing a tab only hides it: the chat, its messages and its work stay.
export const TABS_MAX = 12;

export function openTabs(project) {
  const chats = allChats(project);
  const byId = new Map(chats.map((c) => [c.id, c]));
  const current = chats.find((c) => c.current);
  const ids = (Array.isArray(project.tabs) ? project.tabs : []).filter((id) => byId.has(id) && !byId.get(id).archived);
  if (current && !ids.includes(current.id)) ids.push(current.id);
  return ids.map((id) => byId.get(id));
}

// Keeps these chats as tabs (the newest TABS_MAX).
export function withTabs(project, ...chatIds) {
  const ids = [...new Set([...openTabs(project).map((c) => c.id), ...chatIds.filter(Boolean)])];
  return { ...project, tabs: ids.slice(-TABS_MAX) };
}

export function closeTab(project, chatId, now = Date.now()) {
  const tabs = openTabs(project).map((c) => c.id);
  const at = tabs.indexOf(chatId);
  if (at < 0 || tabs.length < 2) return project;
  const rest = tabs.filter((id) => id !== chatId);
  const next = chatId === project.chatId ? switchChat(project, rest[Math.min(at, rest.length - 1)], now) : project;
  return { ...next, tabs: rest };
}

export function archiveChat(project, chatId, archived = true, now = Date.now()) {
  let p = withChats(project, now);
  if (archived && chatId === p.chatId) {
    const other = allChats(p).filter((c) => !c.current && !c.archived).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    if (!other) return project;
    p = switchChat(p, other.id, now);
  }
  return { ...setChatMeta(p, chatId, { archived: Boolean(archived) }), ...(archived ? { tabs: (p.tabs || []).filter((id) => id !== chatId) } : {}) };
}
