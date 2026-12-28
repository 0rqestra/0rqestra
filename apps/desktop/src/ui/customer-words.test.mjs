// The customer app (Orqestra) in its own words: the account screens say what an account does there (projects and chats
// follow it to every device, account sync in main/sync), and neither signing up nor Help sends a customer to Claude Code
// or Codex. Orqestra Dev, where an account is optional and the person's own AI tools do the work, keeps its own words.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const src = read('./AccountWelcome.jsx');

describe('the account screens', () => {
  it('say that projects and chats follow the account in the customer app', () => {
    expect(src).not.toContain('chats stay in this browser');
    expect(src).not.toContain('Your projects and files stay on this computer');
    expect(src).toContain('Your projects and chats follow it to every device you sign in on');
    expect(src).toContain('Your projects and chats follow it to the web and your other devices. Files in your folders stay on this computer.');
  });

  it('are backed by account sync in the web app and in the customer desktop app', () => {
    expect(read('../../../web/src/web-main.ts')).toMatch(/registerSyncIpc\(fromPage, getWindow, \{[^}]*signedInUser: \(\) => teams\.service\.currentUserId\(\)/);
    expect(read('../main/main.ts')).toMatch(/registerSyncIpc\(isFromMainWindow[^\n]*FLAVOR\.flavor === "commercial" \? teams\.service\.currentUserId\(\)/);
  });

  it('leave Claude Code and Codex out of signing up for the customer app, and keep them in Dev', () => {
    expect(src).toContain('customer={!onContinueLocal}');
    expect(src).toContain("{customer ? 'We email you a code to confirm your address.' : 'We email you a code to confirm your address. Your account is separate from Claude Code and Codex.'}");
  });

  it('offer the customer app a free account that puts a team of AI models to work, and keep Dev’s friends and projects', () => {
    expect(src).toContain("onContinueLocal ? 'Create an account to add friends and work on projects together, or sign in if you already have one.' : 'Create a free account to put a team of AI models to work, or sign in if you already have one.'");
  });
});

describe('when the Orqestra server cannot be reached', () => {
  it('says local projects keep working only where there is a way on without an account, and says it once', () => {
    expect(read('../main/teams/teams-service.ts')).toContain(`const SERVER_DOWN = "Can't reach the Orqestra server. Check your internet connection and try again.";`);
    expect(src).toContain("{view.serverProblem}{onContinueLocal ? ' Local projects keep working without it.' : ''}");
    const friends = read('./FriendsPage.jsx');
    expect(friends).not.toContain('Could not reach the Orqestra server: {view.serverProblem}');
    expect(friends).toContain('<span>{view.serverProblem}</span>');
  });
});

describe('the help dialog', () => {
  const shell = read('./Shell.jsx');
  const help = shell.slice(shell.indexOf('export function HelpDialog('), shell.indexOf('export function UpdateIntro('));

  it('starts a customer with Orqestra’s own AI, and Dev with Claude Code or Codex', () => {
    expect(help).toContain('{customer ? <li>Orqestra’s own AI is ready from the start.');
    expect(help).toContain(': <li>Connect <strong>Claude Code</strong> or <strong>Codex</strong> under AI accounts');
    expect(read('./App.jsx')).toContain("<HelpDialog web={Boolean(appInfo?.web||appInfo?.platform==='web')} customer={Boolean(flavor.commercial)}");
  });

  it('says plans start by themselves, as they do unless the project turns it off', () => {
    expect(help).not.toContain('nothing runs until you press');
    expect(help).toContain('the team starts on it at once, and its progress shows in the chat. To press <strong>Start</strong> yourself, turn off <strong>Start automatically</strong> on the plan.');
    const app = read('./App.jsx');
    expect(app).toContain('if(project.autoStart===false||general)return;');
    expect(app).toContain('autoStart={project.autoStart!==false}');
  });

  it('warns a customer that GitHub issues are public before they report a problem', () => {
    expect(help).toContain("{customer && ' Issues are public, so leave out personal details and anything from your projects that should stay private.'}");
  });
});
