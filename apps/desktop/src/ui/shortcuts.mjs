// Keyboard shortcuts like Claude's: Ctrl+K searches, Ctrl+Shift+O starts a new chat, Ctrl+B shows or hides the
// sidebar and Ctrl+, opens Settings, as in most desktop apps (Cmd on a Mac). They work everywhere, also while typing, since none of them types a character.
// Read once, when it is first needed: the app shows these labels on every render (also for every word of a reply).
let mac = null;
const isMac = () => (mac ??= typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || ''));

export function appShortcut(e) {
  // Shift+Esc goes to the message box from anywhere, as in ChatGPT.
  if (e.key === 'Escape' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) return 'focusInput';
  const mod = e.ctrlKey || e.metaKey;
  if (!mod || e.altKey) return null;
  const key = String(e.key || '').toLowerCase();
  // Ctrl+Shift+C copies the chat's last answer and Ctrl+Shift+; its last code block, as in ChatGPT (chat-copy.mjs). With
  // Shift held, ; reads as : on a US keyboard; on a Swedish or German one ; is Shift+, already.
  if (key === 'c' && e.shiftKey) return 'copyAnswer';
  if ((key === ';' || key === ':') && e.shiftKey) return 'copyCode';
  if (key === 'k' && !e.shiftKey) return 'search';
  if (key === 'o' && e.shiftKey) return 'newChat';
  if (key === 'b' && !e.shiftKey) return 'sidebar';
  if (key === ',' && !e.shiftKey) return 'settings';
  // Ctrl+/ shows the keyboard shortcuts, as in ChatGPT. On a Swedish or German keyboard / is Shift+7, so Shift may be held.
  if (key === '/') return 'help';
  return null;
}

// Ctrl+Shift+M (Cmd on a Mac) starts or stops voice input. Only the microphone button listens for it, so the
// keys stay free while the app has no transcriber and the button is hidden (VoiceInput.jsx).
export function isDictateShortcut(e) {
  return Boolean((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && String(e.key || '').toLowerCase() === 'm');
}

// A touch screen without a mouse: a phone, or a tablet without a trackpad.
export const TOUCH_ONLY = '(hover: none) and (pointer: coarse)';
export const touchOnly = () => Boolean(globalThis.matchMedia?.(TOUCH_ONLY).matches);

// Typing starts a message, as in ChatGPT and Claude: a character typed while nothing that takes keys has focus (the
// page itself, after it loads or after a click on empty space, or the conversation) goes to the message box. Keys
// with Ctrl, Cmd or Alt, Space, keys while a dialog is open and keys an input method is still composing are left alone.
export function typesIntoMessage(e, active, modalOpen = false) {
  if (!e || modalOpen || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.isComposing || e.keyCode === 229) return false;
  const key = String(e.key || '');
  if (key === ' ' || [...key].length !== 1) return false;
  return Boolean(active) && (active.tagName === 'BODY' || Boolean(active.classList?.contains('chat-scroll')));
}

// Whether the message box takes focus when the app opens: not on a touch screen, where that opens the on-screen
// keyboard over the page, and not away from something that already has focus.
export function focusesMessageOnOpen({ touch = touchOnly(), active } = {}) {
  return !touch && (!active || active.tagName === 'BODY');
}

// Whether a key in a message box sends the message. Enter sends and Shift+Enter starts a new line. On a touch screen
// without a mouse the keyboard's return key starts a new line, as in ChatGPT and Claude on a phone, and the send button
// sends; Ctrl or Cmd+Enter still sends from a tablet's keyboard. An Enter that finishes a word in an input method
// (Japanese, Chinese, Korean) never sends.
export function sendsOnEnter(e, touch = touchOnly()) {
  if (e?.key !== 'Enter' || e.shiftKey) return false;
  if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) return false;
  return Boolean(e.ctrlKey || e.metaKey) || !touch;
}

// ↑ in an empty message box, as in Slack and Teams: the last queued message comes back to the box, or else the last
// message you sent opens for editing. Not with Shift, Ctrl, Cmd or Alt, not while an input method is composing, and not
// once the box holds anything (even a new line), where ↑ moves the cursor.
export function recallsLast(e, text) {
  if (e?.key !== 'ArrowUp' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) return false;
  return text === '';
}

// queue: while Orqestra replies, Ctrl+Enter (as in Claude) or Enter puts the message in the queue (chats.mjs).
const KEYS = { search: ['K'], newChat: ['Shift', 'O'], sidebar: ['B'], settings: [','], help: ['/'], dictate: ['Shift', 'M'], attach: ['U'], queue: ['Enter'], find: ['F'], copyAnswer: ['Shift', 'C'], copyCode: ['Shift', ';'] };
// Keys pressed alone, without Ctrl or Cmd.
const PLAIN = { recall: ['↑'], focusInput: ['Shift', 'Esc'] };
export function shortcutKeys(name, mac = isMac()) {
  return PLAIN[name] || [mac ? '⌘' : 'Ctrl', ...(KEYS[name] || [])];
}
export function shortcutLabel(name, mac = isMac()) {
  return shortcutKeys(name, mac).join(mac ? '' : '+');
}

// Arrow keys in a menu, as in the menus of the system: Down and Up move to the next and the previous row and wrap around,
// Home and End go to the first and the last row. Null for any other key, so that key keeps doing what it does.
const MENU_KEYS = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
export function nextMenuRow(rows, active, key) {
  if (!rows?.length || !MENU_KEYS.includes(key)) return null;
  const at = rows.indexOf(active);
  if (key === 'Home') return rows[0];
  if (key === 'End') return rows.at(-1);
  if (key === 'ArrowDown') return rows[(at + 1) % rows.length];
  return rows[at <= 0 ? rows.length - 1 : at - 1];
}

// The shortcuts Help lists, in the order people need them. Find in this chat is the desktop app's own (FindBar.jsx): a
// browser keeps its own Ctrl+F, so the web leaves it out (helpShortcuts).
export const HELP_SHORTCUTS = [['search', 'Search chats, projects and actions'], ['newChat', 'New chat'], ['find', 'Find in this chat'], ['attach', 'Add files or photos'], ['queue', 'Queue a message while Orqestra replies'], ['recall', 'Edit your last message, from an empty message box'], ['focusInput', 'Go to the message box'], ['copyAnswer', 'Copy the last answer'], ['copyCode', 'Copy the last code block'], ['sidebar', 'Show or hide the sidebar'], ['settings', 'Open settings'], ['help', 'Show these keyboard shortcuts']];
export function helpShortcuts(web = Boolean(globalThis.window?.__ORQESTRA_WEB__)) {
  return web ? HELP_SHORTCUTS.filter(([name]) => name !== 'find') : HELP_SHORTCUTS;
}
