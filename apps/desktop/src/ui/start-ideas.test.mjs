import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { START_IDEAS, isNewUser } from './onboarding.mjs';

const app = fs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('./look.css', import.meta.url), 'utf8');

describe('the start mode', () => {
  it('counts someone as new until they have sent a message in any chat', () => {
    expect(isNewUser([])).toBe(true);
    expect(isNewUser([{ id: 'general', messages: [] }, { id: 'p1', messages: [], chats: [{ id: 'c0' }] }])).toBe(true);
    // A message from the app or a reply alone does not count; only what the person sent does.
    expect(isNewUser([{ id: 'p1', messages: [{ kind: 'assistant', text: 'Hi' }, { kind: 'teamInfo' }] }])).toBe(true);
    expect(isNewUser([{ id: 'general', messages: [] }, { id: 'p1', messages: [{ kind: 'user', text: 'Build a game' }] }])).toBe(false);
    // A message in a chat that is put away counts too.
    expect(isNewUser([{ id: 'p1', messages: [], chats: [{ id: 'c0', messages: [{ kind: 'user', text: 'Hello' }] }, { id: 'c1' }] }])).toBe(false);
  });

  it('does not break on stored data it does not expect', () => {
    expect(isNewUser(null)).toBe(true);
    expect(isNewUser([null, {}, { messages: 'x', chats: 'y' }, { chats: [null, { messages: null }] }])).toBe(true);
  });

  it('offers three short ideas that each ask for something to build in the browser', () => {
    expect(START_IDEAS).toHaveLength(3);
    expect(new Set(START_IDEAS.map((i) => i.id)).size).toBe(3);
    for (const idea of START_IDEAS) {
      expect(idea.label.length).toBeLessThanOrEqual(16);
      expect(idea.text).toMatch(/^Build /);
      expect(idea.text).toMatch(/browser|page/);
      // Every icon exists in the window's icon set.
      expect(app).toMatch(new RegExp(`\\n  ${idea.icon}: `));
    }
  });

  it('shows the ideas only in an empty chat, with an AI ready, for someone new', () => {
    expect(app).toContain("const startIdeas=project.messages.length===0&&toolReady&&isNewUser(projects);");
    expect(app).toContain('{startIdeas&&<div className="start-ideas">');
    expect(app).toContain("startIdeas?'Describe what you want to build…':'How can I help you today?'");
  });

  it('puts the idea in the message box without sending it', () => {
    const block = app.slice(app.indexOf('{startIdeas&&<div className="start-ideas">'), app.indexOf('<form className="composer"'));
    expect(block).toContain('role="group" aria-label="Ideas to start from"');
    expect(block).toContain('onClick={()=>{setInput(idea.text);focusComposer();}}');
    expect(block).not.toMatch(/send(Message|Live)\(/);
  });

  it('styles the ideas as buttons that read on both themes', () => {
    expect(css).toMatch(/\.start-ideas-row button\{[^}]*background:var\(--shell-card\)/);
    expect(css).toMatch(/\.start-ideas-row button\{[^}]*min-height:36px/);
    expect(css).not.toContain('.starter-pills');
  });
});
