import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { notReady } from './flavor-ui.mjs';
import { resetText } from './backup-ui.mjs';

// Orqestra Dev's card in an empty chat when no AI can answer. It asked everyone to "Connect an AI to start", also
// someone whose Claude Code was installed but signed out (the button then opened AI accounts, where they had to find
// Claude and press Sign in), whose AI had reached its usage limit, or whose API keys were switched off.
const read = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const tool = (provider, name, extra = {}) => ({ provider, name, installed: true, signedIn: true, subscription: true, exhausted: null, meteredDisabled: false, models: [], ...extra });
const claude = (extra) => tool('claude', 'Claude Code', extra);
const codex = (extra) => tool('codex', 'Codex', extra);
const gemini = (extra) => tool('gemini', 'Gemini', extra);
const key = (extra) => tool('conn_fakemodel01', 'Fake model', { billing: 'api', ...extra });
const signedOut = { signedIn: false, subscription: false };

describe("Orqestra Dev's card when no AI can answer", () => {
  it('names an AI that is installed but signed out, and its button opens that AI in AI accounts', () => {
    expect(notReady([claude(signedOut), codex({ installed: false, ...signedOut })], false)).toEqual({
      title: 'Sign in to Claude Code', text: 'Claude Code is installed on this computer. Sign in once with your Claude account and it is ready.',
      button: 'Sign in', action: 'accounts', focus: 'claude', note: null });
    expect(notReady([gemini(signedOut)], false).text).toBe('Gemini is installed on this computer. Sign in once with your Google account and it is ready.');
    // Signed in with an API key, which Orqestra never uses for Claude Code.
    expect(notReady([claude({ subscription: false, authMethod: 'api_key' })], false)).toMatchObject({
      title: 'Sign in to Claude Code', text: 'Claude Code is signed in with an API key, which Orqestra does not use. Sign in with your Claude account instead.', focus: 'claude' });
    // The AI chosen below the message box decides while another works.
    expect(notReady([codex(), claude(signedOut)], false, 'claude')).toMatchObject({ title: 'Sign in to Claude Code', focus: 'claude' });
  });

  it('says an AI reached its usage limit, with when it resets', () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    expect(notReady([claude({ exhausted: { reset } })], false)).toEqual({
      title: 'Claude Code has reached its usage limit', text: `${resetText(reset)} You can connect another AI in the meantime.`,
      button: 'Connect another AI', action: 'accounts', note: null });
    // Chosen below the message box while another AI works: choose that one, no button.
    expect(notReady([claude({ exhausted: { reset: null } }), codex()], false, 'claude')).toEqual({
      title: 'Claude Code has reached its usage limit', text: 'Choose another AI below the message box.', button: null, action: null, note: null });
  });

  it('says the API keys are off, and that the chosen AI is gone while another works', () => {
    expect(notReady([key({ meteredDisabled: true })], false)).toEqual({
      title: 'Your API keys are off', text: 'Turn on Allow metered API usage in AI accounts to use them. The AI company bills each request.',
      button: 'Open AI accounts', action: 'accounts', note: null });
    expect(notReady([codex()], false, 'claude')).toEqual({ title: 'The AI you chose is not available', text: 'Choose another one below the message box.', button: null, action: null, note: null });
  });

  it('keeps "Connect an AI to start" when there is nothing to sign in to', () => {
    for (const statuses of [[], null, [claude({ installed: false, ...signedOut })], [claude({ ...signedOut, checkFailed: true })], [key(signedOut)]]) {
      const card = notReady(statuses, false);
      expect(card.title).toBe('Connect an AI to start');
      expect(card.focus).toBeUndefined();
    }
  });

  it('opens AI accounts at that AI, with a way back to the chat', () => {
    const app = read('App.jsx');
    expect(app).toContain('const aiWaiting=!toolReady&&providersLoaded&&appInfo?notReady(chatProviders,flavor.commercial,chosenTarget?.provider):null;');
    expect(app).toContain("else{if(aiWaiting.focus)setAccountsFocus({provider:aiWaiting.focus,back:'Back to the chat'});setPage('accounts');}");
    expect(app).toContain("backLabel={accountsFocus?(accountsFocus.back||'Back to the run'):null}");
    expect(app).toContain('focus={accountsFocus?.provider||null}');
    // AI accounts opens the panel of the AI it is given.
    expect(read('AddAI.jsx')).toContain('useEffect(() => { if (focus) { const t = tiles.find((x) => x.tool === focus); if (t) setOpen(t.id); } }, [focus, tiles.length > 0]);');
  });
});
