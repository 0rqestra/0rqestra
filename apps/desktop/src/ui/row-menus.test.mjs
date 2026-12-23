import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { placeMenu, pointerAnchor } from './menu-placement.mjs';

const read = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
const view = { width: 1440, height: 900 };

describe('right-clicking a row in the sidebar', () => {
  it('opens the menu at the pointer, inside the window', () => {
    const menu = { width: 220, height: 150 };
    expect(placeMenu(pointerAnchor(100, 200, 220), menu, view)).toMatchObject({ left: 100, top: 204, width: 220 });
    // Near the right edge it moves left; near the bottom it opens above the pointer.
    expect(placeMenu(pointerAnchor(1400, 200, 220), menu, view).left).toBe(1440 - 220 - 8);
    expect(placeMenu(pointerAnchor(100, 880, 220), menu, view).top).toBe(880 - 4 - 150);
  });

  it('gives projects their ⋯ menu and chats the actions of their hover buttons', () => {
    const file = read('ProjectMenu.jsx');
    expect(file).toContain("useRowMenu('.nav-project', 300)");
    expect(file).toContain("useRowMenu('.nav-chat', 220)");
    // The browser's own menu is replaced only on the row, not in a text field or inside the open menu.
    expect(file).toContain("if (e.target.closest?.('input, textarea, [role=menu]')) return;");
    expect(file).toContain('e.preventDefault();');
    // The keyboard's menu key gives no pointer position: the menu opens under the row then.
    expect(file).toContain('setAt(fromKeyboard ? { x: r.left + 12, y: r.bottom } : { x: e.clientX, y: e.clientY });');
    const chat = file.slice(file.indexOf('export function ChatMenu('));
    for (const item of ["pick('pin')", "pick('rename')", "pick('delete')"]) expect(chat).toContain(item);
    const app = read('App.jsx');
    expect(app).toContain("<ChatMenu title={c.title} pinned={pinnedIds.has(c.id)} Icon={Icon} onAction={kind=>kind==='pin'?togglePinChat(c.id):kind==='rename'?setDialog({kind:'chat-rename',chatId:c.id,title:c.title}):deleteGeneralChat(c.id)}/>");
    // The anchor takes no room in the row's flex layout.
    expect(read('livechat.css')).toContain('.nav-chat>.chat-menu{display:contents}');
    expect(read('livechat.css')).toContain('.navigation .nav-chat:has(.chat-menu-list){background:var(--nav-hover)}');
  });
});
