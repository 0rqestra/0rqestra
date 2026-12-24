import React, { useEffect, useMemo, useRef, useState } from 'react';
import { markWords, searchActions, searchIndex, searchWorkspace } from './workspace-search.mjs';
import { NARROW } from './pane-layout.mjs';

// The searched words marked, the way Slack and Linear show why a result matched.
const Marked = ({ text, query }) => markWords(text, query).map((part, i) => part.hit ? <mark key={i}>{part.text}</mark> : part.text);

export function SearchDialog({ projects, actions = [], Icon, onOpen, onAction, onClose }) {
  const dialog = useRef(null);
  const input = useRef(null);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [active, setActive] = useState(0);
  const [error, setError] = useState('');
  const index = useMemo(() => searchIndex(projects), [projects]);
  const results = useMemo(() => searchWorkspace(index, query, kind), [index, query, kind]);
  const shown = results.slice(0, 100);
  const acts = useMemo(() => (kind === 'all' ? searchActions(actions, query) : []), [actions, query, kind]);
  // Actions first, then chats and projects, in one list for the arrow keys.
  const items = [...acts.map((action) => ({ action })), ...shown.map((result) => ({ result }))];
  const selected = Math.min(active, Math.max(0, items.length - 1));
  // On a phone the long placeholder is cut off ("…projects and action"); the label for a screen reader stays whole.
  const placeholder = typeof window !== 'undefined' && window.matchMedia?.(NARROW).matches ? 'Search chats and projects' : 'Search chats, projects and actions';
  useEffect(() => {
    const previous = document.activeElement;
    const el = dialog.current;
    el.showModal();
    input.current?.focus();
    return () => { el.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  useEffect(() => { dialog.current?.querySelector(`[data-result="${selected}"]`)?.scrollIntoView({ block: 'nearest' }); }, [selected, query, kind]);
  const choose = result => { const outcome = onOpen(result); if (typeof outcome === 'string') setError(outcome); else onClose(); };
  // The box closes first, so an action that opens a dialog or fades the theme starts from the page without it.
  const run = action => { onClose(); requestAnimationFrame(() => onAction?.(action.id)); };
  const pick = item => { if (item?.action) run(item.action); else if (item?.result) choose(item.result); };
  return <dialog ref={dialog} className="workspace-search" aria-labelledby="workspace-search-title" onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); onClose(); } }}>
    <div className="workspace-search-content" onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); } }}>
      <header className="workspace-search-head">
        <h2 id="workspace-search-title" className="sr-only">Search chats, projects and actions</h2>
        <Icon name="search" size={21}/>
        <input ref={input} value={query} onChange={e => { setQuery(e.target.value); setActive(0); }} placeholder={placeholder} aria-label="Search chats, projects and actions" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="workspace-search-results" aria-activedescendant={items.length ? `workspace-result-${selected}` : undefined} onKeyDown={e => {
          if (e.isComposing || e.nativeEvent?.isComposing) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive(items.length ? (selected + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length : 0); }
          if (e.key === 'Enter') { e.preventDefault(); pick(items[selected]); }
        }}/>
        <button type="button" className="icon-button" aria-label="Close search" onClick={onClose}><Icon name="close" size={19}/></button>
      </header>
      <div className="workspace-search-filters" role="group" aria-label="Search in">
        {[['all', 'All'], ['project', 'Projects'], ['chat', 'Chats']].map(([value, label]) => <button key={value} type="button" aria-pressed={kind === value} onClick={() => { setKind(value); setActive(0); input.current?.focus(); }}>{label}</button>)}
      </div>
      <p className="workspace-search-count" role="status">{query.trim() ? `${acts.length + results.length} ${acts.length + results.length === 1 ? 'result' : 'results'}` : 'Your projects and chats'}{results.length > shown.length ? ' · Showing the first 100; type more to narrow the search.' : ''}</p>
      {error && <p className="workspace-search-count" role="alert">{error}</p>}
      <div className="workspace-search-results" id="workspace-search-results" role="listbox" aria-label="Search results">
        {acts.map((action, i) => <button key={`action:${action.id}`} id={`workspace-result-${i}`} data-result={i} type="button" role="option" tabIndex={-1} aria-selected={selected === i} className="workspace-search-result is-action" onClick={() => run(action)}>
          <Icon name={action.icon} size={19}/>
          <span><strong><Marked text={action.label} query={query}/></strong><small>Action</small></span>
          {action.keys ? <kbd className="workspace-search-keys" aria-hidden="true">{action.keys}</kbd> : <span className="workspace-search-enter" aria-hidden="true">↵</span>}
        </button>)}
        {shown.map((result, j) => { const i = acts.length + j; return <button key={result.key} id={`workspace-result-${i}`} data-result={i} type="button" role="option" tabIndex={-1} aria-selected={selected === i} className="workspace-search-result" onClick={() => choose(result)}>
          <Icon name={result.kind === 'project' ? 'folder' : 'chat'} size={19}/>
          <span><strong><Marked text={result.title} query={query}/></strong><small>{result.kind === 'project' ? 'Project' : result.projectName}</small>{query.trim() && result.snippet && <span className="workspace-search-snippet"><Marked text={result.snippet} query={query}/></span>}</span>
          <span className="workspace-search-enter" aria-hidden="true">↵</span>
        </button>; })}
      </div>
      {!items.length && <p className="workspace-search-empty">{query.trim() ? 'No matches. Try other words.' : 'Your saved projects and chats will appear here.'}</p>}
      <footer className="workspace-search-footer"><span><kbd>↑</kbd> <kbd>↓</kbd> Choose</span><span><kbd>Enter</kbd> Open</span><span><kbd>Esc</kbd> Close</span></footer>
    </div>
  </dialog>;
}
