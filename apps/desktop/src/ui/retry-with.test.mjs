// "Try again with…" beside Retry under the last answer (live-chat.mjs: retryChoices, LiveChat.jsx: RetryWith): the same
// question to another AI, for this answer only, kept beside the old answer as a version.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const app = read('./App.jsx');
const chat = read('./LiveChat.jsx');

describe('try again with another AI', () => {
  it('sends the question again to the AI picked, keeping the earlier answers as versions', () => {
    expect(app).toContain('function retryReply(messageId,other=null){');
    expect(app).toContain('sendLive(user.text,ms.slice(0,u),(user.attachments||[]).filter(a=>a.id),{...keepVersions(ms,u),...(other?{target:other}:{})});}');
  });

  it("answers with that AI this time only: the reply and the request use it, and the chat's choice is not changed", () => {
    expect(app).toContain('const to=opts.target?effectiveTarget(opts.target,chatProviders):target;');
    expect(app).toContain('newAssistant(messageId,opts.codexOnly?{provider:"codex",model:null,effort:null}:to)');
    expect(app).toContain("provider:to.provider,model:to.model,effort:to.effort,...(to.family&&to.model==='auto'?{family:to.family}:{}),...(to.agentKey?{agent:{key:to.agentKey}}:{})");
    expect(app).not.toContain('provider:target.provider,model:target.model');
    // Picking an AI in the menu never calls changeTarget, which sets "Who answers" for the chat.
    expect(app).toContain('onPick:(t)=>retryReply(m.id,t)');
  });

  it('is offered under the last answer only, when it can be retried and more than one AI can answer', () => {
    expect(app).toContain('const againWith=useMemo(()=>retryChoices(chatProviders),[chatProviders]);');
    expect(app).toContain("retryWith={m.id===project.messages[project.messages.length-1]?.id&&!replying[project.id]&&!m.readOnly&&againWith.length>1?{choices:againWith,onPick:(t)=>retryReply(m.id,t)}:null}");
    expect(chat).toContain('{onRetry && retryWith?.choices?.length > 1 && <RetryWith choices={retryWith.choices} onPick={retryWith.onPick} Icon={Icon} />}');
    // Not on an answer that stopped at a usage limit: Retry is not offered there either.
    expect(chat).toContain('retryWith={quota ? null : retryWith}');
  });

  it('is a menu a keyboard can use: it says it opens a menu, arrow keys move, Escape gives focus back', () => {
    const menu = chat.slice(chat.indexOf('function RetryWith('), chat.indexOf('export function MessageActions('));
    expect(menu).toContain('aria-haspopup="menu" aria-expanded={open}');
    expect(menu).toContain('aria-label="Try again with another AI"');
    expect(menu).toContain('role="menu" aria-label="Try again with"');
    expect(menu).toContain('nextMenuRow(');
    expect(menu).toContain("box.current?.querySelector('.retry-with-button')?.focus()");
    expect(menu).toContain('onClick={() => { setOpen(false); onPick(c.target); }}');
  });
});
