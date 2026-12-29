import React, { useEffect, useRef, useState } from 'react';
import { STATUS_LABEL } from './activity.mjs';

// The project's open chats as tabs. Closing a tab hides it; the chat and its work stay (Activity → Chats).
export const TAB_MARK = { needs_input: '!', approval: '!', usage_limit: '!', failed: '✕', interrupted: '!', blocked: '‖', paused: '‖', queued: '…', running: '●', completed: '✓' };

export function StatusMark({ status }) {
  const mark = TAB_MARK[status];
  return mark ? <span className={`status-mark is-${status}`} role="img" aria-label={STATUS_LABEL[status]} title={STATUS_LABEL[status]}>{mark}</span> : null;
}

export function ChatTabs({ tabs, statusOf, attention, activityOpen, onOpen, onClose, onNew, onRename, onActivity }) {
  const [naming, setNaming] = useState(null);
  // The open chat's tab stays in view when there are more tabs than fit.
  const list = useRef(null);
  const openId = tabs.find((chat) => chat.current)?.id;
  useEffect(() => { list.current?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [openId, tabs.length]);
  const finish = (save) => {
    if (save && naming.title.trim()) onRename(naming.id, naming.title.trim());
    setNaming(null);
  };
  return (
    <div className="chat-tabs">
      <div className="chat-tabs-list" ref={list} role="tablist" aria-label="Open chats">
        {tabs.map((chat) => (
          <div key={chat.id} className={`chat-tab ${chat.current ? 'is-current' : ''}`}>
            {naming?.id === chat.id
              ? <input autoFocus className="chat-tab-name" aria-label="Chat name" maxLength={50} value={naming.title}
                onChange={(e) => setNaming({ id: chat.id, title: e.target.value })} onBlur={() => finish(true)}
                onKeyDown={(e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); }} />
              : <button type="button" role="tab" aria-selected={chat.current} className="chat-tab-open" title={`${chat.title} (double-click to rename)`}
                onClick={() => onOpen(chat.id)} onDoubleClick={() => setNaming({ id: chat.id, title: chat.title })}>
                <StatusMark status={statusOf(chat.id)} /><span className="chat-tab-title">{chat.title}</span>
              </button>}
            {tabs.length > 1 && <button type="button" className="chat-tab-close" title="Close tab (the chat and its work stay)" aria-label={`Close the tab ${chat.title}`} onClick={() => onClose(chat.id)}>×</button>}
          </div>
        ))}
        <button type="button" className="chat-tab-new" title="New chat" aria-label="New chat" onClick={onNew}>+</button>
      </div>
      <button type="button" className="chat-tabs-activity" aria-pressed={activityOpen} onClick={onActivity}>
        Activity{attention > 0 && <span className="attention-badge" aria-label={`${attention} need attention`}>{attention}</span>}
      </button>
    </div>
  );
}
