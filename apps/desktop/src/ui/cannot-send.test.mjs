import { describe, expect, it } from 'vitest';
import { cannotSendText, effectiveTarget } from './live-chat.mjs';
import { resetText } from './backup-ui.mjs';

// Orqestra Dev, a message that cannot go out: the toast used to say "Connect Claude Code, Codex, Gemini, Copilot or Kimi
// in AI accounts, then choose it below the message box" whatever the reason.
const tool = (provider, name, extra = {}) => ({ provider, name, installed: true, subscription: true, exhausted: null, meteredDisabled: false, models: [], ...extra });
const claude = (extra) => tool('claude', 'Claude Code', extra);
const codex = (extra) => tool('codex', 'Codex', extra);
const key = (extra) => tool('conn_fakemodel01', 'Fake model', { billing: 'api', ...extra });

// Each case is one where nothing can answer, as the chat sees it (effectiveTarget gives no tool).
const check = (statuses, chosen) => {
  expect(effectiveTarget(chosen ? { provider: chosen, model: 'auto' } : null, statuses).provider).toBe('none');
  return cannotSendText(statuses, chosen);
};

describe('why a message cannot be sent', () => {
  it('asks for an AI when there is none', () => {
    expect(check([], null)).toBe('Connect Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts first.');
    expect(check([claude({ installed: false, subscription: false })], 'auto')).toBe('Connect Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts first.');
    expect(cannotSendText(undefined)).toBe('Connect Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts first.');
  });

  it('says the API keys are off, not to connect one, when the metered switch is off', () => {
    expect(check([key({ meteredDisabled: true })], null)).toBe('Your API keys are off. Turn on Allow metered API usage in AI accounts to use them.');
    // The key was chosen below the message box and another AI works.
    expect(check([key({ meteredDisabled: true }), codex()], 'conn_fakemodel01'))
      .toBe('Your API keys are off. Turn on Allow metered API usage in AI accounts to use them, or choose another AI below the message box.');
  });

  it('names the AI that reached its usage limit, with when it resets', () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    expect(check([claude({ exhausted: { reset } })], 'auto'))
      .toBe(`Claude Code has reached its usage limit. ${resetText(reset)} Connect another AI in AI accounts, or wait until it resets.`);
    // Chosen below the message box while another AI works; no reset time reported.
    expect(check([claude({ exhausted: { reset: null } }), codex()], 'claude')).toBe('Claude Code has reached its usage limit. Choose another AI below the message box.');
  });

  it('asks for another AI when the chosen one is gone and another works', () => {
    expect(check([codex()], 'claude')).toBe('The AI you chose is not available now. Choose another one below the message box.');
    // Not installed: there is nothing to sign in to.
    expect(check([claude({ installed: false, subscription: false }), codex()], 'claude')).toBe('The AI you chose is not available now. Choose another one below the message box.');
  });

  it('asks to sign in to an AI that is installed but signed out, or signed in with an API key', () => {
    expect(check([claude({ subscription: false })], null)).toBe('Sign in to Claude Code in AI accounts first.');
    expect(check([claude({ signedIn: true, subscription: false })], 'auto')).toBe('Sign in to Claude Code in AI accounts first.');
    // Chosen below the message box while another AI works (this said "not available now").
    expect(check([claude({ subscription: false }), codex()], 'claude')).toBe('Sign in to Claude Code in AI accounts, or choose another AI below the message box.');
    // The first one in the list the app reports, and only the person's own AI tools: a connection or a tool that could not
    // be checked is not "signed out".
    expect(check([codex({ subscription: false }), claude({ subscription: false })], null)).toBe('Sign in to Codex in AI accounts first.');
    expect(check([claude({ subscription: false, checkFailed: true })], null)).toBe('Connect Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts first.');
    expect(check([key({ subscription: false })], null)).toBe('Connect Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts first.');
    // A used-up AI is named before one to sign in to, and one to sign in to before API keys that are off.
    expect(check([codex({ subscription: false }), claude({ exhausted: { reset: null } })], null)).toBe('Claude Code has reached its usage limit. Connect another AI in AI accounts, or wait until it resets.');
    expect(check([key({ meteredDisabled: true }), claude({ subscription: false })], null)).toBe('Sign in to Claude Code in AI accounts first.');
    // The chosen AI decides: its keys are off, though Claude Code could be signed in.
    expect(check([key({ meteredDisabled: true }), claude({ subscription: false })], 'conn_fakemodel01')).toBe('Your API keys are off. Turn on Allow metered API usage in AI accounts to use them.');
  });
});
