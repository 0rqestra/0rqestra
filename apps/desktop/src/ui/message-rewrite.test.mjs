// Editing a sent message in place, as in ChatGPT and Claude (chats.mjs: rewritable, LiveChat.jsx: MessageRewrite).
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chatTitle, nameAfterRewrite, rewritable, rewriteFrom } from './chats.mjs';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const user = (id, more = {}) => ({ id, kind: 'user', text: `question ${id}`, ...more });
const reply = (id, more = {}) => ({ id, kind: 'assistant', text: `answer ${id}`, status: 'done', ...more });

describe('editing a sent message in place', () => {
  it('rewrites the last message the person typed, with the messages before it as the history', () => {
    const ms = [user('u1'), reply('a1'), user('u2', { attachments: [{ id: 'f1', name: 'a.png' }, { name: 'gone' }] }), reply('a2')];
    expect(rewritable(ms, 'u2')).toBe(true);
    expect(rewriteFrom(ms, 'u2')).toEqual({ history: ms.slice(0, 2), attachments: [{ id: 'f1', name: 'a.png' }] });
    expect(rewritable([user('u1')], 'u1')).toBe(true);
    // Not an earlier message: that would take the rest of the conversation with it.
    expect(rewritable(ms, 'u1')).toBe(false);
    expect(rewriteFrom(ms, 'u1')).toBeNull();
  });

  it('leaves alone what would vanish from the chat while its work goes on', () => {
    for (const after of [reply('a1', { planStarted: true }), reply('a1', { planning: { status: 'running' } }), reply('a1', { readOnly: true }), { id: 't1', kind: 'team', runId: 'r1' }, { id: 'g1', kind: 'githubRepo', status: 'ask' }, { id: 'i1', kind: 'teamInfo' }]) {
      expect(rewritable([user('u1'), after], 'u1')).toBe(false);
    }
    for (const m of [user('u1', { to: 'Builder' }), user('u1', { auto: 'continue' }), user('u1', { chain: { id: 'c' } }), user('u1', { requirements: ['x'] }), user('u1', { readOnly: true })]) {
      expect(rewritable([m, reply('a1')], 'u1')).toBe(false);
    }
    for (const bad of [null, undefined, 'x', [], [null]]) expect(rewritable(bad, 'u1')).toBe(false);
    expect(rewritable([user('u1'), reply('a1')], 'a1')).toBe(false);
  });

  it('names a project after the new text when its first message is rewritten, unless it has another name', () => {
    const ms = [user('u1', { text: 'Write a short report on remote work' }), reply('a1')];
    const named = { name: chatTitle(ms), autoNamed: true, messages: ms };
    expect(nameAfterRewrite(named, 'u1', 'What is 2 + 2?')).toBe('What is 2 + 2?');
    expect(nameAfterRewrite(named, 'u1', 'A much longer question about how remote teams plan their week')).toBe('A much longer question about how remote teams…');
    // A name the person chose, a plan's goal (autoNamed is then false), a later message, or no text: the name stays.
    expect(nameAfterRewrite({ ...named, name: 'Remote work' }, 'u1', 'What is 2 + 2?')).toBeNull();
    expect(nameAfterRewrite({ ...named, autoNamed: false }, 'u1', 'What is 2 + 2?')).toBeNull();
    const two = [...ms, user('u2'), reply('a2')];
    expect(nameAfterRewrite({ ...named, messages: two }, 'u2', 'What is 2 + 2?')).toBeNull();
    expect(nameAfterRewrite(named, 'u1', '   ')).toBeNull();
    expect(nameAfterRewrite(null, 'u1', 'x')).toBeNull();
  });

  it('is wired into the chat: the bubble turns into the box, and Send asks again from there', () => {
    const app = read('./App.jsx');
    expect(app).toContain('function editUserMessage(m){if(canRewrite(m)){setRewriting(m.id);return;}setInput(m.text);');
    expect(app).toContain('const canRewrite=m=>!replyingHere&&toolReady&&!pendingPermission.current&&rewritable(project.messages,m.id);');
    expect(app).toContain('sendLive(text,from.history,from.attachments,keepVersions(project.messages,from.history.length));');
    expect(app).toContain("rewriting===m.id?<MessageRewrite text={m.text} onCancel={()=>{setRewriting(null);focusComposer();}} onSend={t=>rewriteUserMessage(m,t)}/>");
    // A chat that becomes a project when it asks for a build still does, and a text that can no longer be asked again in
    // place is not lost: both go to the message box.
    expect(app).toContain('if(!from||(general&&needsProject(text,wantsTeam,from?.history||project.messages))){setInput(text);');
    expect(app).toContain('const name=nameAfterRewrite(project,m.id,text);if(name)patchProject({name});sendLive(');
    const chat = read('./LiveChat.jsx');
    expect(chat).toContain('export function MessageRewrite({ text, onSend, onCancel })');
    expect(chat).toContain("if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }");
    expect(chat).toContain('else if (sendsOnEnter(e)) { e.preventDefault(); send(); }');
    expect(chat).toContain('disabled={!changed}');
    // On a phone, Copy and Edit under a message are visible (they were there, but invisible without hover).
    expect(read('./look.css')).toContain('@media (hover:none) and (pointer:coarse){.message-user>.message-actions{opacity:1}}');
  });
});
