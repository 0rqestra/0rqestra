// How many chats may have a reply under way at once, and what waits when they all are. The window decides
// here, by the same rules main enforces (main/chat-service.ts), so nothing is sent only to be refused.

export const DEFAULT_ACTIVE_CHATS = 3;
export const MAX_ACTIVE_CHATS = 8;

export const activeLimit = (project) => {
  const n = project?.maxActiveChats;
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_ACTIVE_CHATS) : DEFAULT_ACTIVE_CHATS;
};

// A reply is kept under its project and chat.
export const slotKey = (projectId, chatId) => `${projectId}:${chatId || 'c0'}`;
const inProject = (replying, projectId) => Object.keys(replying || {}).filter((k) => k.startsWith(`${projectId}:`) && replying[k]);

// writes: this message lets the AI change files in the project folder; writers: the slots whose reply does.
// Returns null when it may start, or why it has to wait.
export function waitReason({ project, chatId, replying, writes = false, writers = {} }) {
  const mine = slotKey(project.id, chatId);
  if (replying?.[mine]) return 'This chat already has a reply under way.';
  const busy = inProject(replying, project.id);
  if (busy.length >= activeLimit(project)) return `${busy.length} chats are already working (this project's limit).`;
  if (Object.values(replying || {}).filter(Boolean).length >= MAX_ACTIVE_CHATS) return `${MAX_ACTIVE_CHATS} replies are already running.`;
  if (writes && busy.some((k) => writers[k])) return 'Another chat is changing files in this project.';
  return null;
}

// The first queued message that may start now, in the order they were queued; a chat keeps its own order.
export function nextToStart(queue, { projects, replying, writers }) {
  const held = new Set();
  for (const item of queue || []) {
    const key = slotKey(item.projectId, item.chatId);
    if (held.has(key)) continue;
    const project = projects.find((p) => p.id === item.projectId);
    if (project && !waitReason({ project, chatId: item.chatId, replying, writes: item.writes, writers })) return item;
    held.add(key);
  }
  return null;
}
