// The AI button under the message box (LiveChat.jsx ChatTargetPicker) when no AI can answer: an AI that is installed but
// signed out is named, and the button opens its sign-in in AI accounts, as the empty chat's card does (flavor-ui.mjs
// devNotReady). Source checks (no DOM in these tests), and the choice itself from live-chat.mjs.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { whyNoAnswer } from './live-chat.mjs';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const claude = { provider: 'claude', name: 'Claude Code', installed: true, signedIn: false, subscription: false };

describe('the AI button under the message box with no AI ready', () => {
  it('names the signed-out AI and asks App to open its sign-in', () => {
    const src = read('./LiveChat.jsx');
    expect(src).toContain("const signIn = why?.reason === 'signIn' ? why.tool : null;");
    expect(src).toContain("onClick={() => onAccounts?.(signIn?.provider)}>{customer ? 'Plan and usage' : signIn ? `Sign in to ${signIn.name || 'your AI'}` : 'Connect an AI'}</button>");
    // App opens AI accounts on that AI, with a way back to the chat.
    expect(read('./App.jsx')).toContain("onAccounts={(focus)=>{if(typeof focus==='string')setAccountsFocus({provider:focus,back:'Back to the chat'});setPage('accounts');}}");
  });

  it('is the sign-in only for an AI that is installed and signed out', () => {
    expect(whyNoAnswer([claude])).toMatchObject({ reason: 'signIn', tool: { provider: 'claude' } });
    expect(whyNoAnswer([{ ...claude, installed: false }]).reason).toBe('none');
    // A status check that failed is not a sign-out.
    expect(whyNoAnswer([{ ...claude, checkFailed: true }]).reason).toBe('none');
  });
});

describe('the usage card in AI accounts', () => {
  it('says "1 AI request", not "1 AI requests"', () => {
    expect(read('./AddAI.jsx')).toContain("<span>{u.calls === 1 ? 'AI request' : 'AI requests'}</span>");
  });
});
