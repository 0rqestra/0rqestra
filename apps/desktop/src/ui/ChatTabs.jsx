import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { STATUS_LABEL } from './activity.mjs';
import { placeMenu, pointerAnchor } from './menu-placement.mjs';
import { cleanTabName, tabMenuItems } from './chat-tabs.mjs';

// The project's open chats as tabs. Closing a tab hides it; the chat and its work stay (Activity → Chats).
// Right-click (or the menu key) on a tab: Rename, Close tab, New chat. Double-click or F2 renames too.
export const TAB_MARK = { needs_input: '!', approval: '!', usage_limit: '!', failed: '✕', interrupted: '!', blocked: '‖', paused: '‖', queued: '…', running: '●', completed: '✓' };

export function StatusMark({ status }) {
  const mark = TAB_MARK[status];
  return mark ? <span className={`status-mark is-${status}`} role="img" aria-label={STATUS_LABEL[status]} title={STATUS_LABEL[status]}>{mark}</span> : null;
}

const MENU_WIDTH = 220;

function TabMenu({ menu, count, onPick, onClose }) {
  const list = useRef(null);
  const [place, setPlace] = useState(null);
  useLayoutEffect(() => {
    const h = list.current?.scrollHeight || 120;
    setPlace(placeMenu(pointerAnchor(menu.x, menu.y, MENU_WIDTH), { width: MENU_WIDTH, height: h }, { width: window.innerWidth, height: window.innerHeight }));
    list.current?.querySelector('button')?.focus();
  }, [menu]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    const onDown = (e) => { if (!list.current?.contains(e.target)) onClose(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('blur', onClose);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); window.removeEventListener('blur', onClose); };
  }, [onClose]);
  const move = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...list.current.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  };
  return createPortal(
    <div ref={list} className="chat-tab-menu" role="menu" aria-label={`Tab ${menu.title}`} onKeyDown={move}
      style={place ? { left: place.left, top: place.top, width: place.width } : { visibility: 'hidden' }}>
      {tabMenuItems(count).map((item) => (
        <button key={item.id} type="button" role="menuitem" title={item.title} onClick={() => onPick(item.id)}>
          <span>{item.label}</span>{item.hint && <small>{item.hint}</small>}
        </button>
      ))}
    </div>,
    document.body,
  );
}

export function ChatTabs({ tabs, statusOf, attention, activityOpen, onOpen, onClose, onNew, onRename, onActivity }) {
  const [naming, setNaming] = useState(null);
  const [menu, setMenu] = useState(null);
  // The open chat's tab stays in view when there are more tabs than fit.
  const list = useRef(null);
  const openId = tabs.find((chat) => chat.current)?.id;
  useEffect(() => { list.current?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [openId, tabs.length]);
  const finish = (save) => {
    const name = save ? cleanTabName(naming.title) : null;
    if (name && name !== naming.old) onRename(naming.id, name);
    setNaming(null);
  };
  const rename = (chat) => { setMenu(null); setNaming({ id: chat.id, title: chat.title, old: chat.title }); };
  const openMenu = (e, chat) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const fromKeyboard = !e.clientX && !e.clientY;
    setMenu({ id: chat.id, title: chat.title, x: fromKeyboard ? r.left + 8 : e.clientX, y: fromKeyboard ? r.bottom : e.clientY });
  };
  const pick = (action) => {
    const chat = tabs.find((t) => t.id === menu?.id);
    setMenu(null);
    if (!chat) return;
    if (action === 'rename') rename(chat);
    if (action === 'close') onClose(chat.id);
    if (action === 'new') onNew();
  };
  return (
    <div className="chat-tabs">
      <div className="chat-tabs-list" ref={list} role="tablist" aria-label="Open chats">
        {tabs.map((chat) => (
          <div key={chat.id} className={`chat-tab ${chat.current ? 'is-current' : ''} ${menu?.id === chat.id ? 'has-menu' : ''}`} onContextMenu={(e) => naming?.id !== chat.id && openMenu(e, chat)}>
            {naming?.id === chat.id
              ? <input autoFocus className="chat-tab-name" aria-label="Chat name" maxLength={50} value={naming.title}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setNaming({ ...naming, title: e.target.value })} onBlur={() => finish(true)}
                onKeyDown={(e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); }} />
              : <button type="button" role="tab" aria-selected={chat.current} className="chat-tab-open" title={`${chat.title} (right-click to rename or close)`}
                onClick={() => onOpen(chat.id)} onDoubleClick={() => rename(chat)} onKeyDown={(e) => { if (e.key === 'F2') { e.preventDefault(); rename(chat); } }}>
                <StatusMark status={statusOf(chat.id)} /><span className="chat-tab-title">{chat.title}</span>
              </button>}
            {tabs.length > 1 && naming?.id !== chat.id && <button type="button" className="chat-tab-close" title="Close tab (the chat and its work stay)" aria-label={`Close the tab ${chat.title}`} onClick={() => onClose(chat.id)}>×</button>}
          </div>
        ))}
        <button type="button" className="chat-tab-new" title="New chat" aria-label="New chat" onClick={onNew}>+</button>
      </div>
      <button type="button" className="chat-tabs-activity" aria-pressed={activityOpen} onClick={onActivity}>
        Activity{attention > 0 && <span className="attention-badge" aria-label={`${attention} need attention`}>{attention}</span>}
      </button>
      {menu && <TabMenu menu={menu} count={tabs.length} onPick={pick} onClose={() => setMenu(null)} />}
    </div>
  );
}
