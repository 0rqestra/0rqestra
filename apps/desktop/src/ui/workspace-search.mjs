import { chatList, isGeneral } from './chats.mjs';

const plain = value => String(value || '').replace(/\s+/g, ' ').trim();

// A message as people read it, for search and its excerpts: no ** or ` marks, a link's text without its address,
// headings and quotes without their # and >, and no drawing data (the JSON of a chart, the source of a diagram).
// The code inside other code blocks stays searchable. HTML-like text is left as it is (React shows it as text).
export function readableText(markdown) {
  return String(markdown || '')
    .replace(/```[ \t]*(chart|plot|plot3d|figure|mermaid)\b[\s\S]*?(```|$)/gi, ' ')
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[\s(])\*(?=\S)([^*\n]*?\S)\*(?=$|[\s).,!?:;])/gm, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,3}>[ \t]?/gm, '');
}

// A title or excerpt split where the searched words are, for marking them: [{ text, hit }]. Case does not matter.
export function markWords(text, query) {
  const value = String(text || '');
  const words = [...new Set(plain(query).split(' ').filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!words.length || !value) return [{ text: value, hit: false }];
  const pattern = new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu');
  const parts = [];
  let last = 0;
  for (const match of value.matchAll(pattern)) {
    if (match.index > last) parts.push({ text: value.slice(last, match.index), hit: false });
    parts.push({ text: match[0], hit: true });
    last = match.index + match[0].length;
  }
  if (last < value.length) parts.push({ text: value.slice(last), hit: false });
  return parts;
}
const lower = value => plain(value).normalize('NFC').toLocaleLowerCase();

// A chat started with New chat is stored as a project of its own (standaloneChat), but the sidebar lists it as a chat
// under Recent or Pinned. Search does the same: one result, under Chats, and not also a "Project" nobody made.
const onlyChats = project => isGeneral(project) || Boolean(project.standaloneChat);

// Den öppna chattens meddelanden finns på projektet; sparade chattar har egna meddelanden.
export function searchIndex(projects) {
  return projects.flatMap(project => {
    const projectName = onlyChats(project) ? 'Chats' : project.name;
    const entries = onlyChats(project) ? [] : [{ key: `project:${project.id}`, kind: 'project', projectId: project.id, title: project.name, projectName, text: '' }];
    for (const chat of chatList(project)) {
      const messages = chat.current ? project.messages : project.chats?.find(c => c.id === chat.id)?.messages;
      // A chat from New chat goes by the name the sidebar shows (one it was given or got from its plan), not by its first
      // question: a renamed chat, or a branch of one, otherwise showed up under another name.
      const title = project.standaloneChat && project.name ? project.name : chat.title;
      entries.push({ key: `chat:${project.id}:${chat.id}`, kind: 'chat', projectId: project.id, chatId: chat.id, title, projectName,
        text: plain((messages || []).map(m => typeof m.text === 'string' ? readableText(m.text) : '').join(' ')) });
    }
    return entries.map(entry => ({ ...entry, titleLower: lower(entry.title), textLower: lower(entry.text), projectLower: lower(entry.projectName) }));
  });
}

export function searchWorkspace(index, query, kind = 'all') {
  const words = lower(query).split(' ').filter(Boolean);
  return index.filter(entry => (kind === 'all' || entry.kind === kind) && words.every(word =>
    `${entry.titleLower} ${entry.projectLower} ${entry.textLower}`.includes(word)))
    .map(entry => {
      const at = words.length ? entry.textLower.indexOf(words.find(word => entry.textLower.includes(word)) || '\0') : -1;
      const start = Math.max(0, at - 55);
      return { ...entry, score: words.length && words.every(word => entry.titleLower.includes(word)) ? 2 : words.some(word => entry.titleLower.includes(word)) ? 1 : 0,
        snippet: entry.text ? `${start ? '…' : ''}${entry.text.slice(start, start + 180)}${entry.text.length > start + 180 ? '…' : ''}` : '' };
    }).sort((a, b) => b.score - a.score);
}

// Actions in the same box, as in Linear and VS Code: typing "settings", "dark" or "new" offers to run them. Every typed
// word must start a word of the action's label or its extra words. At most four, so chats and projects stay in view.
export function searchActions(actions, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return (actions || []).filter((a) => {
    const hay = `${a.label} ${a.words || ''}`.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return words.every((w) => hay.some((h) => h.startsWith(w)));
  }).slice(0, 4);
}
