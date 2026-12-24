// The account screens in the customer app (Orqestra) say what an account does there: projects and chats follow it to
// every device (account sync, main/sync), and signing up has nothing to do with Claude Code or Codex. Orqestra Dev,
// where an account is optional, keeps its own words.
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
