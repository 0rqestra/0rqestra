import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { accountSummary, browserNotificationNote, platformLabel, replyNoticesOn, settingsTabs, shownTab, storageNote } from './settings-ui.mjs';
import { MOTION_LABEL } from './work-pulse.mjs';

const web = { platform: 'web', electronVersion: 'web', web: true };
const windows = { platform: 'win32', electronVersion: '39.2.1' };

describe('settings', () => {
  it('leaves sections that only work in the installed app out of the web app', () => {
    const ids = (info) => settingsTabs(info).map(([id]) => id);
    expect(ids(windows)).toContain('docker');
    expect(ids(windows)).toContain('updates');
    expect(ids(web)).not.toContain('docker');
    expect(ids(web)).not.toContain('updates');
    expect(ids(web)).toEqual(['general', 'account', 'ai', 'billing', 'permissions', 'notifications', 'about']);
    // Theme and Motion are in General: a link to the old Appearance section opens General.
    expect(shownTab('appearance', web)).toBe('general');
    // A link to a section the window leaves out opens General.
    expect(shownTab('docker', web)).toBe('general');
    expect(shownTab('docker', windows)).toBe('docker');
    expect(shownTab('billing', web)).toBe('billing');
  });

  it('names each section once, with its own icon, in plain words', () => {
    const tabs = settingsTabs(windows);
    expect(tabs.find(([id]) => id === 'billing')[1]).toBe('Usage');
    expect(new Set(tabs.map(([, , icon]) => icon)).size).toBe(tabs.length);
    expect(Object.values(MOTION_LABEL)).not.toContain('Follow Windows');
  });

  it('says where work is kept, never leaving the row empty', () => {
    expect(storageNote({ web: true })).toBe('Projects and chats are saved in this browser only.');
    expect(storageNote({ web: false })).toMatch(/^Projects and chats are saved on this computer only\. Each project's files stay in its own folder\.$/);
    expect(storageNote({ web: true, synced: true })).toMatch(/in this browser and in your account/);
    const shell = readFileSync(new URL('./Shell.jsx', import.meta.url), 'utf8');
    expect(shell).toContain('<strong>Where your work is kept</strong><small>{storageNote(');
    expect(shell).not.toContain('<h4>Usage left</h4>');
  });

  it('names the app in plain words', () => {
    expect(platformLabel(web)).toBe('Web app');
    expect(platformLabel(windows)).toBe('Windows app · Electron 39.2.1');
    expect(platformLabel({ platform: 'darwin', electronVersion: '39.2.1' })).toBe('macOS app · Electron 39.2.1');
    expect(platformLabel(null)).toBe('Interface preview');
  });

  it('shows who is signed in with the name first, without empty separators', () => {
    expect(accountSummary({ status: 'signed_in', username: 'seastick', displayName: 'Philip', email: 'p@x.se' })).toEqual({ name: 'Philip', details: '@seastick · p@x.se', initial: 'P' });
    expect(accountSummary({ status: 'signed_in', username: 'seastick' })).toEqual({ name: '@seastick', details: '', initial: 'S' });
    expect(accountSummary({ status: 'signed_in', username: 'seastick', email: 'p@x.se' })).toEqual({ name: '@seastick', details: 'p@x.se', initial: 'S' });
    expect(accountSummary({ status: 'signed_out' })).toBe(null);
  });
});

describe('settings rows', () => {
  const shell = readFileSync(new URL('./Shell.jsx', import.meta.url), 'utf8');
  const permissions = shell.slice(shell.indexOf('function PermissionSettings'), shell.indexOf('function AIModelSettings'));

  it('shows each permission as a row with what it is and where it is allowed, like the other settings', () => {
    expect(permissions).toContain('<div className="settings-row"><span><strong>Web search</strong>');
    expect(permissions).toContain('<div className="settings-row"><span><strong>Commands and Chrome</strong><small>Asked for each request, and never kept after the app closes.</small>');
    expect(permissions).toContain('No project always allows it, so Orqestra asks each time.');
    expect(permissions).toContain('className="settings-row permission-project"');
    expect(permissions).not.toContain('<h4>');
    expect(permissions).not.toContain('agents of its team runs search the web');
  });

  it('shows presence as a row with the button that changes it', () => {
    expect(shell).toContain('<div className="settings-row"><span><strong>Presence</strong>');
    expect(shell).toContain("'Automatic: friends see you online while you use Orqestra.'");
    expect(shell).not.toContain('<h4>Presence</h4>');
  });
});

describe('notifications in the web app', () => {
  it('says when the browser blocks them or has none', () => {
    expect(browserNotificationNote('granted')).toBeNull();
    expect(browserNotificationNote('default')).toBeNull();
    expect(browserNotificationNote('denied')).toBe("Your browser blocks notifications from Orqestra. Allow them in the browser's site settings, then turn this on.");
    expect(browserNotificationNote(null)).toBe('This browser cannot show notifications.');
  });
  it('shows the switch on in the browser only when the browser allows them too', () => {
    expect(replyNoticesOn(true, false, null)).toBe(true);
    expect(replyNoticesOn(true, true, 'granted')).toBe(true);
    // On by default, but never asked: the browser shows nothing, so the switch says off and a click asks.
    expect(replyNoticesOn(true, true, 'default')).toBe(false);
    expect(replyNoticesOn(true, true, 'denied')).toBe(false);
    expect(replyNoticesOn(false, true, 'granted')).toBe(false);
  });
  it('asks the browser when the switch is turned on, during the click, and leaves it off when refused', () => {
    const shell = readFileSync(new URL('./Shell.jsx', import.meta.url), 'utf8');
    expect(shell).toContain("{tab === 'notifications' && <NotificationSettings web={isWebApp(appInfo)}/>}");
    expect(shell).toContain("const allowed = !value || !browser || browser.permission === 'granted' || (browser.permission === 'default' && await ask() === 'granted');");
    expect(shell).toContain('try { await browser.requestPermission(); }');
    expect(shell).toContain('checked={on}');
  });
});

describe('About in the web app', () => {
  // Its version was gh-<commit> once deployed, and 0.2.0 without a deploy: neither says anything to a customer, and
  // each page load is the newest anyway. Releases lists the desktop app's downloads, which the web app does not offer.
  const shell = readFileSync(new URL('./Shell.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  it('shows no version number and no link to the desktop downloads', () => {
    expect(shell).toContain("<small>{isWebApp(appInfo) ? 'The newest version each time the page loads' : version ? `Version ${version}` : 'Interface preview'}</small>");
    expect(shell).toContain('{!isWebApp(appInfo) && <div className="settings-row"><span><strong>Releases</strong>');
  });
});

describe('Permissions in the web app', () => {
  // The web app runs no commands and drives no Chrome (web-main.ts: no sandbox), so the row about them is left out.
  const shell = readFileSync(new URL('./Shell.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  it('shows only web search', () => {
    expect(shell).toContain('{!webApp && <div className="settings-row"><span><strong>Commands and Chrome</strong>');
    expect(shell).toContain("<PermissionSettings projects={projects} webApp={isWebApp(appInfo)}/>");
  });
});

describe('Settings → Account before signing in', () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  it('offers Sign in there, where accounts are available, instead of pointing at the menu', () => {
    const shell = read('./Shell.jsx');
    expect(shell).not.toContain('Sign in from the menu at the bottom left');
    expect(shell).toContain("{!profile.summary && profile.onSignIn && <button type=\"button\" className=\"shell-button primary\" onClick={profile.onSignIn}>Sign in</button>}");
    expect(shell).toContain("profile.onSignIn ? 'Not signed in. Sign in to add friends and share projects.' : 'Not signed in. Projects and chats stay on this computer.'");
    // The same accounts as the profile menu's "Sign in or create account": Settings closes and the account screen opens.
    expect(read('./App.jsx')).toContain("onSignIn:window.orqestra?.teams&&!['unconfigured','signed_in'].includes(teamsView?.status)?()=>{setShellDialog(null);setGateOpen(true);}:null,");
  });

  it('shows the workspace with its name and letter, as the sidebar does, not a question mark', () => {
    const shell = read('./Shell.jsx');
    expect(shell).toContain("const letter = (profile.summary?.initial || name.trim().replace(/^@/, '')[0] || '?').toUpperCase();");
    expect(shell).toContain("<strong>{profile.summary?.name || name.trim() || 'Local workspace'}</strong>");
    expect(shell).toContain("<AccountSettings profile={profile} name={name || ''}/>");
  });
});
