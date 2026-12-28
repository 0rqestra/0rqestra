import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { networkMessage } from '../main/connections/openai-compatible.ts';
import { failureView } from './live-chat.mjs';

const chat = readFileSync(new URL('./LiveChat.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const at = 'http://127.0.0.1:8999/v1';
// Electron's net.fetch (the app's) and Node's fetch (tests, scripts) say a refused connection in different words.
const electronRefused = new TypeError('net::ERR_CONNECTION_REFUSED');
const nodeRefused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });

describe('your own AI server that is not running', () => {
  it('says nothing answered at its address, in the app as in Node', () => {
    expect(networkMessage(electronRefused, at)).toBe(`Nothing answered at ${at}. Is the server running?`);
    expect(networkMessage(nodeRefused, at)).toBe(`Nothing answered at ${at}. Is the server running?`);
  });

  it('the chat card says to start the server, not to check the internet', () => {
    const v = failureView({ status: 'failed', reason: 'provider_error', error: networkMessage(electronRefused, at) });
    expect(v.title).toBe('Your AI server is not answering');
    expect(v.text).toBe(`Nothing answered at ${at}. Start the server, or check its address in AI accounts, then try again.`);
    expect(v.text).not.toMatch(/internet/);
    expect(v.accounts).toBe(true);
    expect(chat).toContain("(f.accounts || ['not_installed', 'not_signed_in', 'not_subscription'].includes(m.reason)) && onAccounts && <button");
  });

  it('shows the address without a user name, a password or a query', () => {
    const v = failureView({ error: networkMessage(electronRefused, 'http://me:secret@my-box.lan:8000/v1/?key=abc') });
    expect(v.text).toContain('Nothing answered at http://my-box.lan:8000/v1.');
    expect(v.text).not.toMatch(/secret|key=|me:/);
  });

  it('a name that cannot be looked up may be the internet, so that card stays No connection', () => {
    const message = networkMessage(new TypeError('net::ERR_NAME_NOT_RESOLVED'), 'https://api.example.com/v1');
    expect(message).toContain('net::ERR_NAME_NOT_RESOLVED');
    expect(failureView({ error: message }).title).toBe('No connection');
  });
});

describe('the failure card in a narrow chat', () => {
  const css = readFileSync(new URL('./livechat.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  it('puts its buttons under the text instead of squeezing the text', () => {
    expect(css).toContain('.reply-failure{flex-wrap:wrap}');
    expect(css).toContain('.reply-failure-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 200px}');
    expect(css).toContain('.reply-failure-actions{display:flex;gap:6px;flex:none;align-self:center;margin-left:auto}');
  });
});
