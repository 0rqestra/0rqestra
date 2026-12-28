import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// The controls found in the button and tab review (2026-12-23): one way to each place, settings that show their
// state, and no menu cut off. Read from the source, as the window is not rendered in these tests.
const read = (name) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

describe('the account row', () => {
  it('holds the usage gauge at its right, and the gauge leads to AI accounts', () => {
    const app = read('App.jsx');
    const row = app.slice(app.indexOf('<div className="nav-bottom">'), app.indexOf('</aside>', app.indexOf('<div className="nav-bottom">')));
    expect(row.indexOf('<ProfileMenu')).toBeLessThan(row.indexOf('<UsageButton'));
    expect(row).toContain("onAccounts={()=>setPage('accounts')}");
    const usage = read('Activity.jsx');
    expect(usage).toContain('Manage AI accounts');
    expect(usage).not.toContain('onConnect');
  });

  it('has Plan and usage in the account menu of the customer app, where ChatGPT and Claude put the plan', () => {
    const shell = read('Shell.jsx');
    expect(shell).toMatch(/\{onPlan && <button role="menuitem" className="profile-item" onClick=\{run\(onPlan\)\}><ShellIcon name="card"\/> Plan and usage<\/button>\}/);
    const app = read('App.jsx');
    expect(app).toContain("onPlan={flavor.commercial?()=>setPage('accounts'):null}");
  });
});

describe('connecting an AI', () => {
  it('is offered once by the message box, not a second time under it', () => {
    expect(read('App.jsx')).not.toContain('Connect an AI to start</button>');
  });

  it('can be reached from the Who answers menu', () => {
    const picker = read('LiveChat.jsx');
    expect(picker).toContain('Connect another AI');
    expect(picker).toMatch(/className="picker-accounts" onClick=\{\(\) => \{ setOpen\(false\); setView\(null\); onAccounts\(\); \}\}/);
  });

  it('opens the Who answers menu inside a narrow message box instead of past the chat edge', () => {
    expect(read('look.css')).toMatch(/@container \(max-width:480px\)\{\.composer-footer \.chat-target\{position:static\}/);
  });
});

describe('the project menu', () => {
  it('shows whether "Confirm plans before they start" is on, with a switch', () => {
    const menu = read('ProjectMenu.jsx');
    expect(menu).toMatch(/role="menuitemcheckbox" className="menu-setting" aria-checked=\{project\.autoStart === false\}/);
    expect(menu).toContain("menu-switch ${project.autoStart === false ? 'is-on' : ''}");
  });

  it('lets the person choose how many repair attempts the app makes before it stops', () => {
    const menu = read('ProjectMenu.jsx');
    expect(menu).toContain('aria-label="Repair attempts before it stops"');
    expect(menu).toMatch(/\[1, 3, 5\]\.map\(\(n\) => <button key=\{n\} type="button" role="menuitemradio" aria-checked=\{\(project\.repairLimit \?\? MAX_REPAIRS\) === n\}/);
    const app = read('App.jsx');
    expect(app).toContain("kind.startsWith('repair-limit-')");
    expect(app).toContain('maxRepairs:project.repairLimit');
    expect(read('verified-delivery-hook.mjs')).toContain('maxRepairs: now.maxRepairs');
  });

  it('gives Rename a pencil and each item its own icon', () => {
    const file = read('ProjectMenu.jsx');
    const menu = file.slice(file.indexOf('export function ProjectMenu('), file.indexOf('export function ChatMenu('));
    expect(menu).toContain('<Icon name="edit" size={14}/> Rename');
    const icons = [...menu.matchAll(/role="menuitem" onClick=\{pick\('([a-z-]+)'\)\}><Icon name="([a-z]+)"/g)].map((m) => m[2]);
    expect(new Set(icons).size).toBe(icons.length);
  });
});

describe('AI accounts', () => {
  it('shows paying per use as a switch that says what it means, and how each connected AI is paid for', () => {
    const page = read('AddAI.jsx');
    expect(page).toMatch(/role="switch" aria-checked=\{metered === true\} disabled=\{metered === null\} aria-label=\{commercial \? 'Use your own API keys' : 'Allow metered API usage'\}/);
    expect(page).toContain('Requests through your own API keys are billed per use by the AI company. Subscriptions are not affected.');
    expect(page).toContain("'Metered API · Off'");
    expect(page).not.toContain('<input type="checkbox" checked={metered === true}');
  });
});

describe('the Access dialog', () => {
  it('puts the way back above the title, not beside "Send invitation"', () => {
    const share = read('ShareProject.jsx');
    expect(share).toContain('{backLabel && <button type="button" className="share-back" onClick={onClose}>');
    expect(share).toContain("aria-label={backLabel ? `Back to ${backLabel}` : 'Close'}");
    // The invite row holds only the invitation. (A sign-in message without the cross keeps its one way out.)
    const row = share.slice(share.indexOf('onClick={sendInvite}>Send invitation</button>'));
    expect(row.slice(0, row.indexOf('</div>'))).not.toContain('onClick={onClose}');
  });

  it('draws the "Works for" list like the fields beside it', () => {
    expect(read('livechat.css')).toContain('.fr-field select{height:34px;');
  });
});

describe('switches and choices in one style', () => {
  it('gives every switch the app accent when on, as the other choices in Settings', () => {
    expect(read('shell.css')).toContain('.settings-row input[type=checkbox][role=switch]:checked{background:var(--orq-accent)}');
    expect(read('add-ai.css')).toContain('.billing-switch.is-on{background:var(--orq-accent)}');
    expect(read('look.css')).toContain('.picker-switch[aria-checked=true]{background:var(--orq-accent)}');
    expect(read('livechat.css')).toContain('.menu-switch.is-on{background:var(--orq-accent)}');
  });

  it('shows the team size as three choices side by side, as Motion, not a list that hides two', () => {
    const shell = read('Shell.jsx');
    expect(shell).toContain('<div className="theme-cards motion-options" role="radiogroup" aria-label="Team size for a run">');
    expect(shell).not.toContain('<select aria-label="Team size for a run"');
  });
});

describe('exporting a chat', () => {
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
  const environment = readFileSync(new URL('./ComputerAccess.jsx', import.meta.url), 'utf8');
  it('sits in the chat header for any chat with messages (in the title row on a phone), not in Environment', () => {
    expect(app).toContain('{!narrow&&project.messages.length>0&&<button className="icon-button" title="Export chat as Markdown" aria-label="Export chat" onClick={exportChat}>');
    expect(app).toContain('{narrow&&project.messages.length>0&&<button type="button" className="icon-button chat-export" title="Export chat as Markdown" aria-label="Export chat" onClick={exportChat}>');
    expect(app).not.toContain('onExport={exportChat}');
    expect(environment).not.toContain('Export chat');
  });
  it('downloads in the web app, whose save dialog always answers cancelled', () => {
    expect(app).toContain('if(!api||appInfo?.web){');
    expect(app).toContain('downloadText(document,URL,exportFileName(title),text)');
  });
});

describe('small things in Settings', () => {
  it('makes Releases a link that opens in the browser, not an address to copy by hand', () => {
    const shell = read('Shell.jsx');
    expect(shell).toContain("const RELEASES_URL = 'https://github.com/SEASTICK/0rqestra-realeases/releases';");
    expect(shell).toContain('<a className="shell-button" href={RELEASES_URL} onClick={(e) => { e.preventDefault(); window.orqestra?.chat?.openLink?.(RELEASES_URL); }}>Release notes</a>');
    expect(shell).not.toContain('<small>github.com/SEASTICK/0rqestra-realeases/releases</small>');
  });
  it('marks Usage left with the gauge, as the button by the profile, not a chain link', () => {
    expect(read('Activity.jsx')).toContain('<span className="connection-icon"><Icon name="gauge" size={15} /></span><strong>Usage left</strong>');
  });
});

describe('the Check now button on the usage card', () => {
  it('keeps its padding against the card rule that strips it from link-style buttons', () => {
    const css = ['shell.css', 'livechat.css', 'look.css', 'connections.css', 'app.css'].map((f) => { try { return read(f); } catch { return ''; } }).join('\n');
    expect(css).toContain('.connection-card .usage-check{padding:4px 11px;color:var(--shell-text)}');
  });
});

describe('Environment in the web app', () => {
  const environment = readFileSync(new URL('./ComputerAccess.jsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
  it('shows no Local and Cloud choice where only the cloud exists, only where the team works', () => {
    expect(app).toContain('localAvailable={!appInfo?.web}');
    expect(environment).toContain('{runsOn && onRunsOn && localAvailable && <div className="backup-mode" role="radiogroup" aria-label="Where the team works">');
    expect(environment).toContain("{runsOn === 'cloud' && <p className=\"agent-muted\">The team works in an isolated cloud container.");
    expect(environment).not.toContain('Local work needs the desktop app');
  });
});

