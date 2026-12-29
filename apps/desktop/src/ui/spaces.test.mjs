import { describe, expect, it } from 'vitest';
import { removeChat, startChat, switchChat } from './chats.mjs';
import { DEFAULT_SPACE, TABS_MAX, allChats, archiveChat, archiveSpace, chatOfMessage, closeTab, createSpace, mapAllChats, mapMessage, messagesOf, moveChat, moveSpace, openTabs, renameSpace, spacesOf, withTabs } from './spaces.mjs';

const msg = (id, extra = {}) => ({ id, kind: 'user', text: `text ${id}`, ...extra });
const project = () => ({ id: 'p1', chatId: 'c0', chats: [{ id: 'c0', title: 'Chat' }, { id: 'c1', title: 'API', messages: [msg('m2')] }], messages: [msg('m1')] });

describe('messages in chats that are not open', () => {
  it('finds and changes a message wherever it is, leaving the other chats alone', () => {
    const p = project();
    expect(chatOfMessage(p, 'm2')).toBe('c1');
    const next = mapMessage(p, 'm2', (m) => ({ ...m, text: 'changed' }));
    expect(messagesOf(next, 'c1')[0].text).toBe('changed');
    expect(next.messages).toBe(p.messages);
    expect(mapMessage(p, 'gone', (m) => m)).toBe(p);
  });

  it('keeps following a message after the person switches chat', () => {
    const switched = switchChat(project(), 'c1');
    const next = mapMessage(switched, 'm1', (m) => ({ ...m, text: 'reply' }));
    expect(messagesOf(next, 'c0')[0].text).toBe('reply');
    expect(next.messages.map((m) => m.id)).toEqual(['m2']);
  });

  it('settles every chat after a restart', () => {
    const next = mapAllChats(project(), (list) => list.map((m) => ({ ...m, settled: true })));
    expect(allChats(next).every((c) => c.messages.every((m) => m.settled))).toBe(true);
  });
});

describe('workspaces', () => {
  it('always has General and keeps the order the person chose', () => {
    let p = createSpace(createSpace(project(), 's1', '  Front  end '), 's2', 'Backend');
    expect(spacesOf(p).map((s) => s.name)).toEqual(['General', 'Front end', 'Backend']);
    p = renameSpace(moveSpace(p, 's2', -1), 's1', 'Frontend');
    expect(spacesOf(p).map((s) => s.name)).toEqual(['General', 'Backend', 'Frontend']);
    expect(renameSpace(p, DEFAULT_SPACE, 'x')).toBe(p);
  });

  it('moves a chat, keeps its place through a switch, and shows it under General while its space is archived', () => {
    let p = moveChat(createSpace(project(), 's1', 'Backend'), 'c1', 's1');
    p = switchChat(switchChat(p, 'c1'), 'c0');
    expect(allChats(p).find((c) => c.id === 'c1').spaceId).toBe('s1');
    const hidden = archiveSpace(p, 's1');
    expect(allChats(hidden).find((c) => c.id === 'c1').spaceId).toBe(DEFAULT_SPACE);
    expect(allChats(archiveSpace(hidden, 's1', false)).find((c) => c.id === 'c1').spaceId).toBe('s1');
    expect(moveChat(p, 'c1', 'nowhere')).toBe(p);
  });

  it('keeps a chat’s place when another chat is removed or started', () => {
    const p = moveChat(createSpace(project(), 's1', 'Backend'), 'c1', 's1');
    expect(removeChat(p, 'c0', 'n').chats.find((c) => c.id === 'c1')).toMatchObject({ spaceId: 's1' });
    expect(startChat(p, 'c9').chats.find((c) => c.id === 'c1')).toMatchObject({ spaceId: 's1' });
  });
});

describe('tabs', () => {
  it('closing a tab hides it and keeps the chat and its messages', () => {
    const p = withTabs(project(), 'c1');
    expect(openTabs(p).map((c) => c.id)).toEqual(['c0', 'c1']);
    const closed = closeTab(p, 'c0');
    expect(closed.chatId).toBe('c1');
    expect(openTabs(closed).map((c) => c.id)).toEqual(['c1']);
    expect(messagesOf(closed, 'c0').map((m) => m.id)).toEqual(['m1']);
    expect(closeTab(closed, 'c1')).toBe(closed);
  });

  it('keeps at most the newest tabs', () => {
    const chats = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, title: `${i}`, messages: [msg(`m${i}`)] }));
    const p = withTabs({ id: 'p', chatId: 'c0', chats, messages: [msg('m0')] }, ...chats.map((c) => c.id));
    expect(p.tabs).toHaveLength(TABS_MAX);
  });

  it('archiving the open chat opens another; the only chat is not archived', () => {
    const next = archiveChat(withTabs(project(), 'c1'), 'c0');
    expect(next.chatId).toBe('c1');
    expect(openTabs(next).map((c) => c.id)).toEqual(['c1']);
    const one = { id: 'p', chatId: 'c0', chats: [{ id: 'c0', title: 'Chat' }], messages: [msg('m1')] };
    expect(archiveChat(one, 'c0')).toBe(one);
  });
});
