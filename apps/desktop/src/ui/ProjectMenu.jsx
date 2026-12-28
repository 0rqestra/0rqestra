import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { placeMenu, pointerAnchor, showLocalProjectActions } from './menu-placement.mjs';
import { removesAsChat } from './project-removal.mjs';
import { MAX_REPAIRS } from './verified-delivery.mjs';

// The ⋯ menu on a project in the sidebar: rename, open its folder, computer access, and removing it
// from 0rqestra. Each removal is explained in a dialog first (ProjectActionDialog), because the words
// "remove" and "unlink" alone do not say what stays.

// Open state, placement and closing for a sidebar menu. It opens beside its ⋯ button, or where the pointer is
// when its row is right-clicked (as in Finder, Slack and Linear). From the keyboard's menu key it opens under the row.
function useRowMenu(rowSelector, width) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(null);
  const [place, setPlace] = useState(null);
  const ref = useRef(null);
  const button = useRef(null);
  const list = useRef(null);
  // Measured after it renders, so the menu is placed with its real height.
  useLayoutEffect(() => {
    if (!open || !list.current || (!at && !button.current)) { setPlace(null); return undefined; }
    const measure = () => {
      const b = at ? pointerAnchor(at.x, at.y, width) : button.current.getBoundingClientRect();
      const h = list.current.scrollHeight;
      setPlace(placeMenu(b, { width, height: h }, { width: window.innerWidth, height: window.innerHeight }));
    };
    measure();
    const close = () => setOpen(false);
    window.addEventListener('resize', measure);
    // The sidebar scrolling would leave the menu behind its row: close it instead.
    const scroller = ref.current?.closest('.nav-scroll');
    scroller?.addEventListener('scroll', close, { passive: true });
    return () => { window.removeEventListener('resize', measure); scroller?.removeEventListener('scroll', close); };
  }, [open, at]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open]);
  useEffect(() => {
    const row = ref.current?.closest(rowSelector);
    if (!row) return undefined;
    const onContext = (e) => {
      if (e.target.closest?.('input, textarea, [role=menu]')) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      const fromKeyboard = !e.clientX && !e.clientY;
      setAt(fromKeyboard ? { x: r.left + 12, y: r.bottom } : { x: e.clientX, y: e.clientY });
      setOpen(true);
    };
    row.addEventListener('contextmenu', onContext);
    return () => row.removeEventListener('contextmenu', onContext);
  }, [rowSelector]);
  const toggle = () => { setAt(null); setOpen((v) => !v); };
  return { open, setOpen, toggle, place, ref, button, list };
}

export function ProjectMenu({ project, link, Icon, onAction, web = false }) {
  // A chat from New chat gets the menu of a chat, as in ChatGPT and Claude. Its computer access and GitHub are under
  // Environment in its header, whether plans start by themselves is on each plan card, and Project Settings is for a
  // shared project.
  const chat = removesAsChat(project, link);
  const worked = chat && (project.messages || []).some((m) => m?.kind === 'team');
  const { open, setOpen, toggle, place, ref, button, list } = useRowMenu('.nav-project', 300);
  const pick = (kind) => () => { setOpen(false); onAction(kind); };
  return (
    <div className="project-menu" ref={ref}>
      <button ref={button} type="button" className="icon-button project-menu-button" aria-label={`More for ${project.name}`} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>⋯</button>
      {open && (
        <div ref={list} className="profile-menu project-menu-list project-menu-fixed" role="menu" aria-label={`${project.name} menu`} style={place ? { position: 'fixed', left: place.left, top: place.top, width: place.width, maxHeight: place.maxHeight, right: 'auto', bottom: 'auto' } : { position: 'fixed', visibility: 'hidden', left: 0, top: 0, width: 248 }}>
          <button type="button" role="menuitem" onClick={pick('pin')}><Icon name="pin" size={14}/> {project.pinned ? 'Unpin' : 'Pin'}</button>
          <button type="button" role="menuitem" onClick={pick('rename')}><Icon name="edit" size={14}/> Rename</button>
          {/* A chat's folder holds what its team made, so it is offered once a team has worked there. */}
          {showLocalProjectActions(web) && (!chat || worked) && <button type="button" role="menuitem" onClick={pick('open')}><Icon name="folder" size={14}/> Open folder</button>}
          {!chat && showLocalProjectActions(web) && <>
          <button type="button" role="menuitem" onClick={pick('access')}><Icon name="link" size={14}/> Computer access</button>
          <button type="button" role="menuitem" onClick={pick('add-repo')}><Icon name="code" size={14}/> Connect GitHub…</button>
          <button type="button" role="menuitem" onClick={pick('canvas')}><Icon name="download" size={14}/> Add from Canvas…</button>
          </>}
          <button type="button" role="menuitem" onClick={pick('memory')}><Icon name="spark" size={14}/> {chat ? 'Memory' : 'Project memory'}{project.memory?.length ? ` (${project.memory.length})` : ''}</button>
          <button type="button" role="menuitem" onClick={pick('share')}><Icon name="user" size={14}/> Add a teammate…</button>
          {link?.project?.workspace?.kind === 'managed' && <button type="button" role="menuitem" onClick={pick('live')}><Icon name="globe" size={14}/> Live view…</button>}
          <div className="project-menu-line" role="separator"/>
          {!chat && <>
          {/* A setting, not an action: its switch shows whether it is on, as settings in menus usually do. */}
          <button type="button" role="menuitemcheckbox" className="menu-setting" aria-checked={project.autoStart === false} onClick={pick('confirm-plans')}><Icon name="check" size={14}/> <span className="menu-setting-label">Confirm plans before they start</span><span className={`menu-switch ${project.autoStart === false ? 'is-on' : ''}`} aria-hidden="true"/></button>
          <button type="button" role="menuitemcheckbox" className="menu-setting" aria-checked={project.autoRepair !== false} onClick={pick('auto-repair')}><Icon name="retry" size={14}/> <span className="menu-setting-label">Repair failed versions by itself</span><span className={`menu-switch ${project.autoRepair !== false ? 'is-on' : ''}`} aria-hidden="true"/></button>
          <div className="menu-choice" role="group" aria-label="Repair attempts before it stops">
            <span>Attempts before it stops</span>
            {[1, 3, 5].map((n) => <button key={n} type="button" role="menuitemradio" aria-checked={(project.repairLimit ?? MAX_REPAIRS) === n} onClick={pick(`repair-limit-${n}`)}>{n}</button>)}
          </div>
          <div className="project-menu-line" role="separator"/>
          <button type="button" role="menuitem" onClick={pick('settings')}><Icon name="settings" size={14}/> Project Settings…</button>
          </>}
          {link && <button type="button" role="menuitem" onClick={pick('unlink')}>Disconnect from the shared project</button>}
          {link && !link.team.isOwner && <button type="button" role="menuitem" className="danger-button" onClick={pick('leave')}>Leave Project…</button>}
          <button type="button" role="menuitem" className="danger-button" onClick={pick('remove')}>{removesAsChat(project, link) ? 'Delete chat…' : 'Remove from Orqestra…'}</button>
        </div>
      )}
    </div>
  );
}

// Right-clicking a chat in the sidebar: the same actions as its hover buttons, where the pointer is. It has no
// button of its own (the row already shows pin, rename and delete on hover), so it renders nothing until opened.
export function ChatMenu({ title, pinned, Icon, onAction }) {
  const { open, setOpen, place, ref, list } = useRowMenu('.nav-chat', 220);
  const pick = (kind) => () => { setOpen(false); onAction(kind); };
  return (
    <span className="chat-menu" ref={ref}>
      {open && (
        <div ref={list} className="profile-menu project-menu-list project-menu-fixed chat-menu-list" role="menu" aria-label={`${title} menu`} style={place ? { position: 'fixed', left: place.left, top: place.top, width: place.width, maxHeight: place.maxHeight, right: 'auto', bottom: 'auto' } : { position: 'fixed', visibility: 'hidden', left: 0, top: 0, width: 220 }}>
          <button type="button" role="menuitem" onClick={pick('pin')}><Icon name="pin" size={14}/> {pinned ? 'Unpin' : 'Pin'}</button>
          <button type="button" role="menuitem" onClick={pick('rename')}><Icon name="edit" size={14}/> Rename</button>
          <div className="project-menu-line" role="separator"/>
          <button type="button" role="menuitem" className="danger-button" onClick={pick('delete')}><Icon name="trash" size={14}/> Delete chat</button>
        </div>
      )}
    </span>
  );
}

const TEXT = {
  remove: {
    title: (p) => `Remove “${p.name}” from Orqestra?`,
    gone: ['The project in the sidebar, with its conversations and team tree', 'Its link to a checkout on this computer, and its computer access'],
    kept: ['The project folder and every file in it', 'The Git working tree, including changes not yet committed', 'The GitHub repository', 'Your agents and their skills: you can add them to another project'],
    button: 'Remove from Orqestra',
  },
  // A chat started with New chat (removesAsChat): it has no folder, Git or GitHub of its own to keep apart.
  removeChat: {
    title: (p) => `Delete “${p.name}”?`,
    gone: ['The chat, with its messages and team tree'],
    kept: ['Files the team made', 'Your agents and their skills: you can add them to another project'],
    button: 'Delete chat',
  },
  unlink: {
    title: (p) => `Disconnect “${p.name}” on this computer?`,
    gone: ['The connection between this project and the shared project, on this computer'],
    kept: ['Your files and folders', 'The shared project: your friends still see it, and you are still in it', 'This project in your sidebar, as a project of your own'],
    button: 'Disconnect',
  },
  leave: {
    title: (p, link) => `Leave “${link?.project.name || p.name}”?`,
    gone: (link) => ['Your access to the project, and the project in your sidebar', 'Your file reservations; tasks you were working on go back to the others', ...((link?.team.projects || []).length > 1 ? [`Your access to the other projects these people share: ${link.team.projects.filter((x) => x.id !== link.project.id).map((x) => x.name).join(', ')}`] : [])],
    kept: ['The files and folders on this computer', 'The project for everyone else, with its files, hosting and history', 'The GitHub repository'],
    button: 'Leave Project',
  },
};

// The dialog for a removal: what goes, what stays, and a running team stopped first.
export function ProjectActionDialog({ kind, project, link, running, Icon, onStop, onConfirm, onClose }) {
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const chat = kind === 'remove' && removesAsChat(project, link);
  const t = chat ? TEXT.removeChat : TEXT[kind];
  const gone = typeof t.gone === 'function' ? t.gone(link) : t.gone;
  const act = async (fn) => {
    setBusy(true);
    setError('');
    try { await fn(); } catch (e) { setError(e?.message || 'That did not work.'); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!running) void act(onConfirm); }}>
      <div className="dialog-heading"><span className="dialog-icon"><Icon name={chat ? 'chat' : 'folder'} size={21}/></span><button className="icon-button" type="button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">{t.title(project, link)}</h2>
      <div className="removal-lists">
        <div><strong>Removed</strong><ul>{gone.map((x) => <li key={x}>{x}</li>)}</ul></div>
        <div><strong>Kept</strong><ul>{t.kept.map((x) => <li key={x}>{x}</li>)}</ul></div>
      </div>
      {link?.project.link?.path && <p className="dialog-description">Checkout on this computer: <span className="setup-path">{link.project.link.path}</span></p>}
      {running && (
        <div className="team-setup-banner" role="alert">
          <span><strong>The team is working in this project.</strong> Stop the run first. Its file reservations are released when it stops.</span>
          <button type="button" className="shell-button primary" disabled={stopping} onClick={() => { setStopping(true); void act(onStop); }}>{stopping ? 'Stopping…' : 'Stop the run'}</button>
        </div>
      )}
      {error && <div className="setup-error" role="alert"><span>{error}</span></div>}
      <div className="dialog-footer">
        <button className="button" type="button" onClick={onClose}>Cancel</button>
        <button className="button primary-button danger-fill" type="submit" disabled={busy || running}>{t.button}</button>
      </div>
    </form>
  );
}

export function RenameProjectForm({ project, Icon, onSave, onClose, entity = 'project' }) {
  const [name, setName] = useState(project.name);
  // The name is selected when the dialog opens, as in Finder and VS Code: typing replaces it, an arrow key keeps it.
  const field = useRef(null);
  useEffect(() => { field.current?.focus(); field.current?.select(); }, []);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()); }}>
      <div className="dialog-heading"><span className="dialog-icon"><Icon name="settings" size={21}/></span><button className="icon-button" type="button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></div>
      <h2 id="dialog-title">Rename {entity}</h2>
      
      <div className="form-fields"><label>{entity==='chat'?'Chat name':'Project name'}<input ref={field} value={name} onChange={(e) => setName(e.target.value)} maxLength={50} required/></label></div>
      <div className="dialog-footer"><button className="button" type="button" onClick={onClose}>Cancel</button><button className="button primary-button" type="submit" disabled={!name.trim() || name.trim() === project.name}>Rename</button></div>
    </form>
  );
}
