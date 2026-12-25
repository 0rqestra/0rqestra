// Settings helpers: which sections the window shows, and plain words for where work is kept, whose account this
// is and which app this is.

// [id, label, icon, only in the installed app]. A section that only works in the installed app is left out of the
// web app, rather than opening to say it is not available here. Theme and Motion are in General (there is no
// Appearance section): a link to 'appearance' opens General.
export const SETTINGS_TABS = [
  ['general', 'General', 'settings'],
  ['account', 'Account', 'user'],
  ['ai', 'AI', 'spark'],
  ['billing', 'Usage', 'card'],
  ['permissions', 'Permissions', 'shield'],
  ['notifications', 'Notifications', 'bell'],
  ['docker', 'Docker', 'monitor', true],
  ['updates', 'Updates', 'refresh', true],
  ['about', 'About', 'info'],
];

export const isWebApp = (appInfo) => Boolean(appInfo?.web || appInfo?.platform === 'web');

// In the web app a notification shows only once the person has allowed it in the browser, and the browser asks only
// during a click. What to say about it (null: nothing), from the browser's permission: 'default', 'granted', 'denied',
// or null where the browser has no notifications.
export function browserNotificationNote(permission) {
  if (!permission) return 'This browser cannot show notifications.';
  if (permission === 'denied') return 'Your browser blocks notifications from Orqestra. Allow them in the browser\'s site settings, then turn this on.';
  return null;
}

// Whether "Reply ready" is shown as on: in the browser only when it is also allowed there, so the switch never says on
// while no notification can show.
export function replyNoticesOn(saved, web, permission) {
  return Boolean(saved) && (!web || permission === 'granted');
}

export function settingsTabs(appInfo) {
  const web = isWebApp(appInfo);
  return SETTINGS_TABS.filter(([, , , desktopOnly]) => !(web && desktopOnly)).map(([id, label, icon]) => [id, label, icon]);
}

// The section to show: a section the window leaves out opens General instead.
export function shownTab(tab, appInfo) {
  return settingsTabs(appInfo).some(([id]) => id === tab) ? tab : 'general';
}

export function storageNote({ web = false, synced = false } = {}) {
  const where = web ? 'in this browser' : 'on this computer';
  if (synced) return `Projects and chats are saved ${where} and in your account, so they are the same wherever you sign in.`;
  return web ? `Projects and chats are saved ${where} only.` : `Projects and chats are saved ${where} only. Each project's files stay in its own folder.`;
}

const OS = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
export function platformLabel(appInfo) {
  if (!appInfo) return 'Interface preview';
  if (isWebApp(appInfo)) return 'Web app';
  const os = OS[appInfo.platform] || appInfo.platform || 'Desktop';
  return appInfo.electronVersion ? `${os} app · Electron ${appInfo.electronVersion}` : `${os} app`;
}

// Who is signed in, as an account page shows it: the name people see, then the username and the email.
export function accountSummary(view) {
  if (!view || view.status !== 'signed_in') return null;
  const handle = view.username ? `@${view.username}` : '';
  const shown = String(view.displayName || '').trim();
  const name = shown || handle || String(view.email || '').split('@')[0] || 'Your account';
  const details = [shown && handle ? handle : '', view.email || ''].filter(Boolean).join(' · ');
  return { name, details, initial: name.replace(/^@/, '').charAt(0).toUpperCase() || '?' };
}
