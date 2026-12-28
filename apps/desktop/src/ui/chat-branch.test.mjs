// Branch in new chat (chats.mjs: branchPoints, branchChat; LiveChat.jsx: the button and BranchNote): a new chat with the
// conversation up to one answer, as in ChatGPT, while the chat it came from stays as it is.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { branchChat, branchPoints, GENERAL_ID } from './chats.mjs';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const user = (id, text, extra = {}) => ({ id, kind: 'user', text, ...extra });
const answer = (id, text, extra = {}) => ({ id, kind: 'assistant', status: 'done', text, provider: 'claude', providerName: 'Claude', model: 'auto', ...extra });
const base = () => ({ id: 'new-chat', name: '', graph: { nodes: [{ id: 'manager', name: 'Manager', role: 'Manager', agent: null }], edges: [] }, messages: [] });
const counter = () => { let n = 0; return () => `copy-${++n}`; };

describe('where a chat can be branched', () => {
  it('at every finished answer before any team work', () => {
    const messages = [user('u1', 'Hi'), answer('a1', 'Hello'), user('u2', 'Plan a trip'), answer('a2', 'Sure'), { id: 't1', kind: 'team', run: { id: 'r1', status: 'done' } }, user('u3', 'And then?'), answer('a3', 'Then this')];
    expect([...branchPoints(messages)]).toEqual(['a1', 'a2']);
  });

  it('not at an answer that is still being written, failed or is empty', () => {
    const messages = [user('u1', 'Hi'), answer('a1', 'Hello'), user('u2', 'More'), answer('a2', '', { status: 'error' }), user('u3', 'Again'), answer('a3', 'Writ', { status: 'streaming' })];
    expect([...branchPoints(messages)]).toEqual(['a1']);
  });

  it('stops where a plan was started or planned, or the cloud or GitHub came in', () => {
    for (const work of [answer('w', 'Plan', { planStarted: 'run-1' }), answer('w', 'Plan', { planning: { status: 'running' } }), { id: 'w', kind: 'cloud', cloud: { runId: 'c1' } }, { id: 'w', kind: 'githubRepo', repo: 'me/app' }, { id: 'w', kind: 'agentQuestion', question: 'Which?' }]) {
      expect([...branchPoints([user('u1', 'Hi'), answer('a1', 'Hello'), work, user('u2', 'Next'), answer('a2', 'After')])]).toEqual(['a1']);
    }
  });

  it('has none for an empty or missing chat', () => {
    expect(branchPoints([]).size).toBe(0);
    expect(branchPoints(undefined).size).toBe(0);
  });
});

describe('the new chat', () => {
  const chat = {
    id: 'chat-1', name: 'Trip to Rome', standaloneChat: true, memory: ['Travels in May'], chatAgent: { key: 'planner', name: 'Planner', tool: 'claude' },
    graph: { nodes: [{ id: 'manager', name: 'Manager', role: 'Manager', agent: { provider: 'codex', model: 'gpt-5' } }], edges: [] },
    messages: [
      user('u1', 'Plan a trip to Rome', { attachments: [{ id: 'f1', name: 'map.png', kind: 'image', size: 10 }], versions: [[user('u0', 'Plan a trip'), answer('a0', 'Old')]], version: 1 }),
      answer('a1', 'Day 1: the Colosseum'),
      { id: 'n1', kind: 'teamInfo', infoType: 'catch-up', text: 'Status' },
      user('u2', 'Make it cheaper'),
      answer('a2', 'Day 1: a walk'),
    ],
  };

  it('holds the conversation up to the answer, with ids of its own and no other versions', () => {
    const p = branchChat(chat, 'a1', base(), counter(), 1000);
    expect(p.messages.map((m) => m.kind)).toEqual(['user', 'assistant', 'branchNote']);
    expect(p.messages.map((m) => m.id)).toEqual(['copy-1', 'copy-2', 'copy-3']);
    expect(p.messages[0]).toEqual({ id: 'copy-1', kind: 'user', text: 'Plan a trip to Rome', attachments: [{ id: 'f1', name: 'map.png', kind: 'image', size: 10 }] });
    expect(p.messages[1].text).toBe('Day 1: the Colosseum');
    expect(p.messages[1].providerName).toBe('Claude');
  });

  it("leaves out the app's own notes, and copies a later answer with the turns before it", () => {
    const p = branchChat(chat, 'a2', base(), counter(), 1000);
    expect(p.messages.map((m) => m.text || m.kind)).toEqual(['Plan a trip to Rome', 'Day 1: the Colosseum', 'Make it cheaper', 'Day 1: a walk', 'branchNote']);
  });

  it('is a plain chat named after the one it came from, first in Recent, with a note pointing back', () => {
    const p = branchChat(chat, 'a1', base(), counter(), 1000);
    expect(p).toMatchObject({ id: 'new-chat', name: 'Branch · Trip to Rome', standaloneChat: true, lastActive: 1000 });
    expect(p.autoTitle).toBeUndefined();
    expect(p.messages.at(-1)).toEqual({ id: 'copy-3', kind: 'branchNote', from: { projectId: 'chat-1', name: 'Trip to Rome' }, at: 1000 });
  });

  it('keeps what the chat knows and who answers in it', () => {
    const p = branchChat(chat, 'a1', base(), counter(), 1000);
    expect(p.memory).toEqual(['Travels in May']);
    expect(p.chatAgent).toEqual({ key: 'planner', name: 'Planner', tool: 'claude' });
    expect(p.graph.nodes[0].agent).toEqual({ provider: 'codex', model: 'gpt-5' });
  });

  it('changes nothing in the chat it came from', () => {
    const before = JSON.stringify(chat);
    branchChat(chat, 'a2', base(), counter(), 1000);
    expect(JSON.stringify(chat)).toBe(before);
  });

  it('is not made at a question, an unknown id or after team work', () => {
    expect(branchChat(chat, 'u1', base(), counter())).toBeNull();
    expect(branchChat(chat, 'nope', base(), counter())).toBeNull();
    const worked = { ...chat, messages: [user('u1', 'Build it'), answer('a1', 'Plan', { planStarted: 'r1' }), user('u2', 'Thanks'), answer('a2', 'Welcome')] };
    expect(branchChat(worked, 'a2', base(), counter())).toBeNull();
  });

  it('from a conversation in Chats, names that conversation and remembers which one it was', () => {
    const general = { id: GENERAL_ID, kind: 'general', name: 'Chats', chatId: 'c7', chats: [{ id: 'c7', title: 'Pasta recipes', named: true, updatedAt: 1 }], messages: [user('u1', 'A pasta for two?'), answer('a1', 'Carbonara')] };
    const p = branchChat(general, 'a1', base(), counter(), 5);
    expect(p.name).toBe('Branch · Pasta recipes');
    expect(p.messages.at(-1).from).toEqual({ projectId: GENERAL_ID, chatId: 'c7', name: 'Pasta recipes' });
  });

  it('shortens a long name', () => {
    const long = { ...chat, name: 'A very long chat name that goes on and on about the trip to Rome in May' };
    expect(branchChat(long, 'a1', base(), counter()).name.length).toBeLessThanOrEqual(50);
  });
});

describe('in the app', () => {
  const app = read('./App.jsx');
  const live = read('./LiveChat.jsx');

  it('offers the button under the branch points of a plain chat, beside Retry', () => {
    expect(app).toContain('const branchable=useMemo(()=>general||project.standaloneChat?branchPoints(project.messages):new Set(),[project.messages,general,project.standaloneChat]);');
    expect(app).toContain('onBranch={branchable.has(m.id)?()=>branchFrom(m.id):null}');
    expect(live).toContain('onBranch={quota ? null : onBranch}');
    expect(live).toContain('{onBranch && <button type="button" className="action-button" title="Branch in new chat: go on from this answer in a new chat, and keep this one as it is" aria-label="Branch in new chat" onClick={onBranch}><Icon name="branch" size={15} /></button>}');
    expect(app).toMatch(/\n {2}branch: <>/);
  });

  it('opens the new chat, ready to type in; a conversation in Chats gets an id first, so the link back finds it', () => {
    expect(app).toContain("function branchFrom(messageId){const source=general?withChats(project):project;const p=branchChat(source,messageId,makeProject(''),id);if(!p)return;setProjects(ps=>[...ps.map(x=>general&&x.id===source.id?withChats(x):x),p]);switchProject(p.id);setView('chat');");
  });

  it('shows where a branch came from, with a link back while that chat is still here', () => {
    expect(app).toContain("{m.kind==='branchNote'?<BranchNote key={m.id} m={m} onOpen={branchSource(m.from)}/>:");
    expect(app).toContain("return projects.some(p=>p.id===from.projectId)?()=>{switchProject(from.projectId);setView('chat');}:null;");
    expect(app).toContain('()=>openGeneralChat(from.chatId)');
    const note = live.slice(live.indexOf('export function BranchNote('), live.indexOf('export function MessageActions('));
    expect(note).toContain('role="note"');
    expect(note).toContain('Branched from {onOpen ? <button type="button" className="branch-note-link" onClick={onOpen}>{name}</button> : <strong>{name}</strong>}');
  });
});
