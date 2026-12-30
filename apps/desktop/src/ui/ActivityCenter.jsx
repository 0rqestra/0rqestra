import React, { useEffect, useState } from 'react';
import { useDrawer } from './Drawer.jsx';
import { QuestionCard, WebSearchCard } from './LiveChat.jsx';
import { AgentQuestionCard } from './AgentQuestion.jsx';
import { StatusMark } from './ChatTabs.jsx';
import { FILTERS, STATUS_LABEL } from './activity.mjs';
import { answersFor, elapsed } from './live-chat.mjs';
import { DEFAULT_SPACE, allChats, spacesOf } from './spaces.mjs';
import { MAX_ACTIVE_CHATS, activeLimit } from './scheduler.mjs';

// The project's Activity Center: what every chat does now, answers to the questions they wait on, and the
// project's chats and workspaces. Everything shown is read from the chats (activity.mjs); nothing is estimated.

const answered = (questions, choices) => {
  const label = (c) => (c.kind === 'skip' ? 'Skipped — the Manager decides' : c.label);
  return { kind: choices.every((c) => c.kind === 'skip') ? 'skip' : 'answers', label: label(choices[0]), items: questions.map((q, i) => ({ question: q.question, answer: label(choices[i]) })) };
};

function Item({ item, actions }) {
  // item.waiting: a run paused for lack of resources. Nothing runs, so it has no clock, Stop or Pause.
  const live = !item.waiting && (item.status === 'running' || item.status === 'approval' || item.status === 'paused');
  const time = item.startedAt ? elapsed((live ? Date.now() : item.endedAt || item.startedAt) - item.startedAt) : null;
  const facts = [item.who, item.label || STATUS_LABEL[item.status], item.progress, live && time].filter(Boolean).join(' · ');
  return (
    <li className={`activity-item is-${item.status}`}>
      <div className="activity-item-head"><StatusMark status={item.status} /><strong>{item.title}</strong></div>
      <small>{facts}</small>
      {item.detail && <p>{item.detail}</p>}
      {item.files?.length > 0 && <p className="activity-files">Changed: {item.files.join(', ')}</p>}
      {item.questions && <QuestionCard questions={item.questions} onAnswer={(choices) => actions.answer(item, answersFor(item.questions, choices), answered(item.questions, choices))} />}
      {item.type === 'agentQuestion' && <AgentQuestionCard m={item.card} busy={false} onAnswer={actions.answerAgent} onChange={actions.changeDecision} />}
      {item.type === 'reply' && item.status === 'approval' && actions.webAsk(item) && <WebSearchCard ask={actions.webAsk(item)} onAnswer={(a) => actions.answerWeb(item, a)} />}
      <div className="activity-actions">
        <button type="button" className="button" onClick={() => actions.open(item.chatId)}>Open chat</button>
        {!item.waiting && (item.status === 'running' || item.status === 'paused') && <button type="button" className="button" onClick={() => actions.stop(item)}>Stop</button>}
        {item.type === 'run' && item.status === 'running' && actions.pause && <button type="button" className="button" onClick={() => actions.pause(item, true)}>Pause</button>}
        {!item.waiting && item.type === 'run' && item.status === 'paused' && actions.pause && <button type="button" className="button" onClick={() => actions.pause(item, false)}>Resume</button>}
        {item.type === 'queued' && <button type="button" className="button" onClick={() => actions.unqueue(item)}>Remove</button>}
      </div>
    </li>
  );
}

function ChatsView({ project, actions }) {
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const spaces = spacesOf(project);
  const open = spaces.filter((s) => !s.archived);
  const words = query.trim().toLowerCase();
  const found = allChats(project).filter((c) => Boolean(c.archived) === showArchived
    && (!words || c.title.toLowerCase().includes(words) || c.messages.some((m) => typeof m.text === 'string' && m.text.toLowerCase().includes(words))));
  return (
    <div className="activity-chats">
      <input type="search" aria-label="Search chats" placeholder="Search chats…" value={query} onChange={(e) => setQuery(e.target.value)} />
      <label className="activity-limit">Chats working at once
        <select value={activeLimit(project)} onChange={(e) => actions.setLimit(Number(e.target.value))}>
          {Array.from({ length: MAX_ACTIVE_CHATS }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
        </select>
      </label>
      {open.map((space) => {
        const chats = found.filter((c) => c.spaceId === space.id);
        if (words && !chats.length) return null;
        return (
          <section key={space.id} aria-label={space.name}>
            <div className="space-head">
              {space.fixed ? <strong>{space.name}</strong>
                : <input className="space-name" aria-label="Workspace name" maxLength={40} defaultValue={space.name} key={space.name} onBlur={(e) => actions.renameSpace(space.id, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />}
              <button type="button" className="provider-text-link" onClick={() => actions.newChat(space.id)}>New chat</button>
              {!space.fixed && <>
                <button type="button" className="provider-text-link" aria-label={`Move ${space.name} up`} onClick={() => actions.moveSpace(space.id, -1)}>↑</button>
                <button type="button" className="provider-text-link" aria-label={`Move ${space.name} down`} onClick={() => actions.moveSpace(space.id, 1)}>↓</button>
                <button type="button" className="provider-text-link" onClick={() => actions.archiveSpace(space.id, true)}>Archive</button>
              </>}
            </div>
            <ul>{chats.map((c) => (
              <li key={c.id} className={c.current ? 'is-current' : ''}>
                <button type="button" className="activity-chat-open" onClick={() => actions.open(c.id)}>{c.title}</button>
                {showArchived
                  ? <button type="button" className="provider-text-link" onClick={() => actions.archiveChat(c.id, false)}>Restore</button>
                  : <>
                    {open.length > 1 && <select aria-label={`Workspace for ${c.title}`} value={c.spaceId} onChange={(e) => actions.moveChat(c.id, e.target.value)}>{open.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}
                    <button type="button" className="provider-text-link" onClick={() => actions.archiveChat(c.id, true)}>Archive</button>
                    <button type="button" className="provider-text-link" onClick={() => actions.deleteChat(c.id)}>Delete</button>
                  </>}
              </li>
            ))}</ul>
          </section>
        );
      })}
      <form className="space-new" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { actions.createSpace(name); setName(''); } }}>
        <input aria-label="New workspace" placeholder="New workspace…" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="button" disabled={!name.trim()}>Add</button>
      </form>
      {spaces.filter((s) => s.archived).map((s) => <p key={s.id} className="team-muted">{s.name} is archived. <button type="button" className="provider-text-link" onClick={() => actions.archiveSpace(s.id, false)}>Restore</button></p>)}
      <button type="button" className="provider-text-link" onClick={() => setShowArchived((v) => !v)}>{showArchived ? 'Show current chats' : 'Show archived chats'}</button>
    </div>
  );
}

export function ActivityCenter({ project, activity, actions, Icon, onClose }) {
  const [view, setView] = useState('activity');
  const [filter, setFilter] = useState('all');
  const [group, setGroup] = useState('chat');
  const drawer = useDrawer(onClose);
  // Elapsed times move while something runs; nothing else is read again.
  const [, tick] = useState(0);
  const running = activity.counts.running > 0;
  useEffect(() => { if (!running) return undefined; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [running]);

  const match = FILTERS.find((f) => f.id === filter).match;
  const groups = new Map();
  for (const chat of activity.chats) {
    const items = chat.items.filter((x) => match(x.status));
    if (!items.length) continue;
    const key = group === 'space' ? chat.spaceId : chat.chatId;
    if (!groups.has(key)) groups.set(key, { label: group === 'space' ? chat.space : chat.title, sub: group === 'space' ? null : chat.space, items: [] });
    groups.get(key).items.push(...items.map((x) => (group === 'space' ? { ...x, title: `${chat.title}: ${x.title}` } : x)));
  }

  return (
    <aside {...drawer} className="task-drawer activity-center" aria-label={`Activity in ${project.name}`}>
      <div className="task-drawer-top">
        <div><span className="eyebrow">ACTIVITY CENTER</span><h2>{project.name}</h2>
          <span className="team-muted">{activity.counts.running} running · {activity.counts.attention} need you · {activity.counts.completed} completed · {activity.counts.queued} queued</span></div>
        <button className="icon-button" title="Close activity" aria-label="Close activity" onClick={onClose}><Icon name="close" /></button>
      </div>
      <div className="activity-tabs">
        {[['activity', 'Activity'], ['chats', 'Chats']].map(([id, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
      </div>
      <div className="task-drawer-scroll">
        {view === 'chats' ? <ChatsView project={project} actions={actions} /> : <>
          <div className="activity-filters">
            <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value)}>{FILTERS.map((f) => <option key={f.id} value={f.id}>{f.label} ({activity.counts[f.id]})</option>)}</select>
            <select aria-label="Group by" value={group} onChange={(e) => setGroup(e.target.value)}><option value="chat">By chat</option><option value="space">By workspace</option></select>
          </div>
          {groups.size === 0 ? <p className="team-muted">Nothing to show here.</p> : [...groups.entries()].map(([key, g]) => (
            <section key={key} className="activity-group">
              <h3>{g.label}{g.sub && <small>{g.sub}</small>}</h3>
              <ul>{g.items.map((item) => <Item key={item.key} item={item} actions={actions} />)}</ul>
            </section>
          ))}
        </>}
      </div>
    </aside>
  );
}
