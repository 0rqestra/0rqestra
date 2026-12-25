import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { QUEUE_MAX, enqueue, queueKey, queueStep, restoreNote, restoredText, withoutQueued } from './chats.mjs';
import { HELP_SHORTCUTS, shortcutLabel } from './shortcuts.mjs';

const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
const item = (n) => ({ id: `q${n}`, text: `Message ${n}`, files: [] });

describe('the message queue', () => {
  it('belongs to one chat, so a message never goes out in another chat', () => {
    expect(queueKey({ id: 'p1', chatId: 'c0' })).toBe('p1:c0');
    expect(queueKey({ id: 'p1', chatId: 'c2' })).not.toBe(queueKey({ id: 'p1', chatId: 'c0' }));
    let q = enqueue({}, 'p1:c0', item(1));
    q = enqueue(q, 'p1:c2', item(2));
    expect(q['p1:c0'].map((x) => x.text)).toEqual(['Message 1']);
    expect(q['p1:c2'].map((x) => x.text)).toEqual(['Message 2']);
  });

  it('keeps the order, skips empty messages and holds at most QUEUE_MAX', () => {
    let q = {};
    for (let n = 1; n <= QUEUE_MAX + 2; n++) q = enqueue(q, 'k', item(n));
    expect(q.k).toHaveLength(QUEUE_MAX);
    expect(q.k[0].text).toBe('Message 1');
    expect(enqueue({}, 'k', { id: 'e', text: '   ' })).toEqual({});
    expect(withoutQueued(q, 'k', 'q2').k.map((x) => x.id)).not.toContain('q2');
  });

  it('waits while Orqestra replies and then sends the first message, one per reply', () => {
    const list = [item(1), item(2)];
    expect(queueStep(list, { replying: true })).toEqual({ kind: 'wait' });
    expect(queueStep([], { replying: false })).toEqual({ kind: 'wait' });
    const step = queueStep(list, { replying: false, last: { status: 'done' } });
    expect(step.kind).toBe('send');
    expect(step.item.text).toBe('Message 1');
    expect(step.rest.map((x) => x.text)).toEqual(['Message 2']);
  });

  it('sends nothing more after a reply was stopped or failed, or while something must be answered first', () => {
    const list = [item(1), item(2)];
    expect(queueStep(list, { last: { status: 'stopped' } })).toMatchObject({ kind: 'restore', why: 'stopped', items: list });
    expect(queueStep(list, { last: { status: 'failed' } })).toMatchObject({ kind: 'restore', why: 'failed' });
    expect(queueStep(list, { last: { status: 'done' }, blocked: 'ask' })).toMatchObject({ kind: 'restore', why: 'ask' });
    expect(queueStep(list, { last: { status: 'done' }, blocked: 'no-ai' })).toMatchObject({ kind: 'restore', why: 'no-ai' });
  });

  it('gives the waiting messages back to the message box after what is already there, and says why', () => {
    expect(restoredText([item(1), item(2)], '')).toBe('Message 1\n\nMessage 2');
    expect(restoredText([item(3)], 'Draft  ')).toBe('Draft\n\nMessage 3');
    expect(restoreNote('stopped', 1)).toBe('Stopped. Your waiting message is back in the message box.');
    expect(restoreNote('stopped', 3)).toBe('Stopped. Your 3 waiting messages are back in the message box.');
    expect(restoreNote('failed', 1)).toBe('The reply failed, so your waiting message is back in the message box.');
    expect(restoreNote('ask', 2)).toBe('Answer the access question first. Your 2 waiting messages are back in the message box.');
    expect(restoreNote('no-ai', 1)).toBe('No AI is ready, so your waiting message is back in the message box.');
  });
});

describe('the queue in the window', () => {
  it('puts a message sent during a reply in the queue instead of dropping it', () => {
    expect(app).not.toContain('if(replying[project.id]||pendingPermission.current)return;');
    expect(app).toContain('if(replying[project.id]){if(waiting.length>=QUEUE_MAX)');
    expect(app).toContain('setQueued(q=>enqueue(q,queueKey(project),{id:id(),text,files}))');
  });

  it('checks the queue whenever a reply ends or another chat opens', () => {
    expect(app).toContain('},[queued,replying,project.id,project.chatId,toolReady]);');
    expect(app).toContain("blocked:pendingPermission.current?'ask':!toolReady?'no-ai':null");
  });

  it('shows the waiting messages above the message box, each with Edit and Remove', () => {
    expect(app).toContain('<div className="queued" role="group" aria-label="Messages waiting to be sent">');
    expect(app).toContain('Queued · sent when Orqestra is done');
    expect(app).toContain('aria-label={`Edit the waiting message: ${q.text.slice(0,40)}`}');
    expect(app).toContain('aria-label={`Remove the waiting message: ${q.text.slice(0,40)}`}');
  });

  it('says how to queue in the message box, as Claude does, and lists the keys in Help', () => {
    // A touch screen has no Ctrl+Enter: the box says what the send button does there.
    expect(app).toContain("(replying[project.id]?(touchOnly()?'Queue a message…':`${shortcutLabel('queue')} to queue`):'Reply…')");
    expect(shortcutLabel('queue', false)).toBe('Ctrl+Enter');
    expect(shortcutLabel('queue', true)).toBe('⌘Enter');
    expect(HELP_SHORTCUTS.map(([name]) => name)).toContain('queue');
  });

  it('shows a button that queues the message while a reply runs, so a phone can queue without Ctrl+Enter', () => {
    // Stop keeps its place at the end (stop-in-composer.test.mjs); the queue button stands before it while there is text
    // in the box during a reply, and Send while a plan or team run goes on.
    expect(app).toContain('{stoppable.any&&!inputEmpty&&replying[project.id]&&<button key="queue" className="send-button" type="submit"');
    const queue = app.indexOf('<button key="queue"'), send = app.indexOf('<button key="send"'), stop = app.indexOf('<button key="stop"');
    expect(queue).toBeGreaterThan(0);
    expect(queue < send && send < stop).toBe(true);
  });

  it('never lets Stop turn into Send under the pointer, which would send what is in the box', () => {
    expect(app).toContain('<button key="stop" className="send-button stop-button" type="button"');
    expect(app).toContain('&&<button key="send" className="send-button" type="submit"');
  });
});
