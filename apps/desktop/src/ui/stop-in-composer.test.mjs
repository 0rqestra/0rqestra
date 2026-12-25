// The Stop button sits in the message box while anything runs in the chat (a reply, a plan being written, a team run),
// as in other AI chats; the cards in the chat no longer have a Stop of their own.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chatWork, stopLabel } from './chats.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('Stop in the message box', () => {
  it('finds what still runs in a chat: the reply, plans being written and team runs', () => {
    expect(chatWork([], null)).toEqual({ reply: null, plans: [], runs: [], any: false });
    expect(chatWork(null, 'req-1')).toEqual({ reply: 'req-1', plans: [], runs: [], any: true });
    const messages = [
      { id: 'a', kind: 'assistant', planning: { status: 'done', requestId: 'p0' } },
      { id: 'b', kind: 'assistant', planning: { status: 'running', requestId: 'p1' } },
      { id: 'c', kind: 'team', run: { id: 'r0', status: 'done' } },
      { id: 'd', kind: 'team', run: { id: 'r1', status: 'running' } },
      { id: 'e', kind: 'team', run: { status: 'running' } },
      null,
    ];
    expect(chatWork(messages, null)).toEqual({ reply: null, plans: ['p1'], runs: ['r1'], any: true });
  });

  it('names what it stops', () => {
    expect(stopLabel({ reply: 'x', plans: [], runs: [] })).toBe('Stop the reply');
    expect(stopLabel({ reply: null, plans: ['p'], runs: [] })).toBe('Stop planning');
    expect(stopLabel({ reply: 'x', plans: ['p'], runs: ['r'] })).toBe('Stop the work');
    expect(stopLabel(null)).toBe('Stop the reply');
  });

  it('shows Stop in the message box for all of it, with Send or Queue next to it when something is typed', () => {
    const app = read('./App.jsx');
    expect(app).toContain('const stoppable=chatWork(project.messages,replying[project.id]);');
    expect(app).toContain('{stoppable.any&&<button key="stop" className="send-button stop-button" type="button" onClick={stopChatWork} title={stopLabel(stoppable)} aria-label={stopLabel(stoppable)}><span className="stop-square"/></button>}');
    expect(app).toContain('{stoppable.any&&!inputEmpty&&replying[project.id]&&<button key="queue"');
    expect(app).toContain('{(!stoppable.any||(!inputEmpty&&!replying[project.id]))&&<button key="send"');
    const stop = app.match(/function stopChatWork\(\)\{[\s\S]*?\}\}/)?.[0] || '';
    expect(stop).toContain('api?.chat?.stop?.(stoppable.reply)');
    expect(stop).toContain('api?.team?.stopPlan?.(r)');
    expect(stop).toContain('api?.team?.stop?.(r)');
  });

  it('has no Stop on the planning and team cards in the chat', () => {
    const cards = read('./TeamRun.jsx');
    expect(cards).not.toContain('onClick={onStop}>Stop</button>');
    expect(cards).toContain('export function TeamRunCard({ run, nameOf, onPause,');
    expect(cards).toContain('export function PlannerCard({ planning, brief, onRetry }) {');
    const app = read('./App.jsx');
    expect(app).not.toContain('onStop={()=>window.orqestra?.team?.stop(m.run.id)}');
    expect(app).not.toContain('onStop={()=>window.orqestra?.team?.stopPlan(');
  });
});
