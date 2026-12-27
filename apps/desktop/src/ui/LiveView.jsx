import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { copyText } from './clipboard.mjs';
import { MODES, ago, buildRows, defaultExpanded, fileLink, heading, modeLabel, noteKindText, noteStatusText, queueSummary, statusInfo } from './live-ui.mjs';

// The live view of a shared project: the builder's files as they change (read-only for everyone but the
// builder), a diff against what you last saw, comments, ideas for the agents, the idea queue, the builder's
// mode switch, "Open preview" (your own run of the app) and "Publish to GitHub". Everything it shows came through
// main/live, which never sends conversations, notes or secret files (see docs/live-shared-folder-design.md).

const msg = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function LiveDialog({ api, sharedProjectId, Icon, notify, onClose }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [path, setPath] = useState(null);
  const [file, setFile] = useState(null);
  const [tab, setTab] = useState('file');
  const [expanded, setExpanded] = useState(() => new Set());
  const [commentAt, setCommentAt] = useState(null);
  const [comment, setComment] = useState('');
  const [idea, setIdea] = useState('');
  const [aboutFile, setAboutFile] = useState(true);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [publish, setPublish] = useState(null);
  const [preview, setPreview] = useState(null);
  const [now, setNow] = useState(Date.now());
  const lastOpened = useRef(null);
  const expandedInit = useRef(false);

  const load = useCallback(async (refresh = true) => {
    try {
      const v = await api.view(sharedProjectId, refresh);
      setView(v);
      if (!expandedInit.current) {
        expandedInit.current = true;
        setExpanded(defaultExpanded(v.tree));
      }
      setError(null);
    } catch (e) {
      setError(msg(e));
    }
  }, [api, sharedProjectId]);

  useEffect(() => {
    void load(true);
    // A signal from main makes this read again; the regular look every 20 s also finds an announcement that was never delivered.
    const off = api.onEvent?.((e) => { if (e?.id === sharedProjectId) void load(false); });
    const poll = setInterval(() => { if (!document.hidden) void load(true); }, 20_000);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => { off?.(); clearInterval(poll); clearInterval(tick); if (lastOpened.current) void api.seen(sharedProjectId, lastOpened.current).catch(() => undefined); };
  }, [api, sharedProjectId, load]);

  const isBuilder = Boolean(view?.you?.isBuilder);
  const mode = view?.mode || 'off';
  const rows = useMemo(() => buildRows(view?.tree || [], expanded), [view, expanded]);
  const [focusKey, setFocusKey] = useState(null);

  const open = async (p) => {
    if (lastOpened.current && lastOpened.current !== p) void api.seen(sharedProjectId, lastOpened.current).catch(() => undefined);
    setPath(p); setTab('file'); setEditing(false); setCommentAt(null);
    try {
      const f = await api.openFile(sharedProjectId, p);
      lastOpened.current = p;
      setFile(f);
      setTab(f.diff && (f.diff.added || f.diff.removed) ? 'changes' : 'file');
    } catch (e) { setFile(null); setError(msg(e)); }
  };

  const act = async (fn, done) => {
    setBusy(true);
    try { const v = await fn(); if (v?.tree) setView(v); setError(null); if (done) notify?.(done); } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  };

  const onTreeKey = (e) => {
    const i = rows.findIndex((r) => r.key === (focusKey || rows[0]?.key));
    const row = rows[i];
    if (!row) return;
    const go = (n) => { const r = rows[Math.max(0, Math.min(rows.length - 1, n))]; setFocusKey(r.key); document.getElementById(`lv-${r.key}`)?.focus(); };
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(i - 1); }
    else if (e.key === 'ArrowRight' && row.kind === 'dir' && !row.open) { e.preventDefault(); toggle(row.path, true); }
    else if (e.key === 'ArrowLeft' && row.kind === 'dir' && row.open) { e.preventDefault(); toggle(row.path, false); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (row.kind === 'dir') toggle(row.path, !row.open); else void open(row.path); }
  };
  const toggle = (p, on) => setExpanded((s) => { const n = new Set(s); if (on) n.add(p); else n.delete(p); return n; });

  const textLines = file?.text != null ? file.text.split('\n') : [];
  const mine = (n) => n.authorId === view?.you?.id;
  const fileNotes = (view?.notes || []).filter((n) => n.path === path && n.kind === 'comment');
  const ideas = (view?.notes || []).filter((n) => n.kind !== 'comment');
  const lastActivity = view?.activity?.[0];

  const sendIdea = () => act(() => api.addNote(sharedProjectId, { kind: 'idea', path: aboutFile && path ? path : null, body: idea }).then((v) => { setIdea(''); return v; }), mode === 'collaborate' ? 'Idea sent to the queue.' : 'Idea noted. It does not change the build in Watch only.');
  const sendComment = () => act(() => api.addNote(sharedProjectId, { kind: 'comment', path, line: commentAt, body: comment }).then((v) => { setComment(''); setCommentAt(null); return v; }), 'Comment saved.');
  const sendEdit = () => act(() => api.addNote(sharedProjectId, { kind: 'edit', path, body: `Edit of ${path}`, text: draft }).then((v) => { setEditing(false); return v; }), 'Edit proposed. The builder decides.');

  const startPreview = async () => {
    setPreview({ state: 'starting', message: 'Bringing the files up to date and starting the app on this computer…' });
    try { setPreview(await api.previewStart(sharedProjectId)); } catch (e) { setPreview({ state: 'failed', message: msg(e) }); }
  };
  const openPublish = () => act(async () => { setPublish({ loading: true, message: '' }); const p = await api.publishPreview(sharedProjectId); setPublish({ ...p, message: '' }); return null; });
  const doPublish = () => act(async () => { const r = await api.publish(sharedProjectId, true, publish.token, publish.message); setPublish(null); return api.view(sharedProjectId, true).then((v) => { notify?.(`Published ${r.commit} to ${r.pushed || 'GitHub'}.`); return v; }); });

  if (!view) return <div className="lv"><div className="dialog-heading"><h2 id="dialog-title">Live</h2><button className="icon-button" type="button" aria-label="Close live view" onClick={onClose}><Icon name="close" /></button></div><p className="agent-muted" role={error ? 'alert' : 'status'}>{error || 'Loading…'}</p></div>;

  return (
    <div className="lv">
      <div className="lv-head">
        <div>
          <h2 id="dialog-title">{heading(view)}</h2>
          <p className="lv-sub" role="status" aria-live="polite">{mode === 'off' ? 'The live view is off.' : lastActivity ? `${lastActivity.text} · ${ago(lastActivity.at, now)}` : 'Waiting for the first change.'}</p>
        </div>
        <div className="lv-head-actions">
          {mode !== 'off' && !isBuilder && <button type="button" className="button" disabled={busy} onClick={startPreview} title="Runs your own copy of the app on this computer. Nothing is streamed from the builder.">Open preview</button>}
          {isBuilder && mode !== 'off' && view.canPublish && <button type="button" className="button" disabled={busy} onClick={openPublish}>Publish to GitHub…</button>}
          <button className="icon-button" type="button" aria-label="Close live view" onClick={onClose}><Icon name="close" /></button>
        </div>
      </div>

      {error && <p className="app-error" role="alert">{error}</p>}
      {!view.available && <p className="agent-muted">This server does not have the live view's database update yet, so the live view cannot start.</p>}

      <div className="lv-mode">
        {isBuilder ? <div role="radiogroup" aria-label="Live mode" className="lv-modes">
          {MODES.map((m) => <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'is-on' : ''} disabled={busy || !view.available} onClick={() => act(() => api.setMode(sharedProjectId, m.id), `${m.label} is on.`)} title={m.detail}>{m.label}</button>)}
          {mode !== 'off' && <button type="button" className="lv-off" disabled={busy} onClick={() => act(() => api.setMode(sharedProjectId, 'off'), 'The live view is off.')}>Turn off</button>}
        </div> : <span className="lv-badge">{modeLabel(mode)}</span>}
        <span className="agent-muted">{mode === 'off' ? (isBuilder ? 'Choose a mode to start sharing your build live. Secret files, notes and agent conversations are never shared.' : 'The builder has not started the live view.') : (isBuilder ? MODES.find((m) => m.id === mode)?.detail : MODES.find((m) => m.id === mode)?.partner) || ''}</span>
      </div>

      {preview && <p className={preview.state === 'running' ? 'agent-muted' : 'app-error'} role="status">{preview.message || (preview.state === 'running' ? 'The app runs on this computer and opened in your browser.' : '')}</p>}

      {publish && <div className="lv-publish" role="region" aria-label="Publish to GitHub">
        <h3>Publish to GitHub</h3>
        {publish.loading ? <p className="agent-muted">Reading what changed…</p> : <>
          <p role="status">{publish.summary}</p>
          {publish.files?.length > 0 && <ul className="lv-pub-files">{publish.files.map((f) => <li key={f.path}><span className={`lv-mark lv-${f.status}`}><span aria-hidden="true">{statusInfo(f.status).mark}</span> {statusInfo(f.status).text}</span> <span className="setup-path">{f.path}</span>{f.added !== null && <small> +{f.added} −{f.removed}</small>}</li>)}</ul>}
          {publish.held?.length > 0 && <details><summary>{publish.held.length} not included</summary><ul>{publish.held.map((h) => <li key={h.path}><span className="setup-path">{h.path}</span><small> {h.text}</small></li>)}</ul></details>}
          {publish.files?.length > 0 && <>
            <label htmlFor="lv-msg">Message for the commit</label>
            <input id="lv-msg" value={publish.message} maxLength={200} onChange={(e) => setPublish({ ...publish, message: e.target.value })} />
            <p className="agent-muted lv-small">Nothing is sent until you press the button. Your own GitHub sign-in is used, and nothing is forced.</p>
          </>}
          <div className="lv-actions">
            {publish.files?.length > 0 && <button type="button" className="button primary-button" disabled={busy || !publish.message.trim()} onClick={doPublish}>Approve and publish</button>}
            <button type="button" className="button" onClick={() => setPublish(null)}>Cancel</button>
          </div>
        </>}
      </div>}

      {mode !== 'off' && <div className="lv-body">
        <section className="lv-tree" aria-label="Files">
          <div className="lv-tree-head"><strong>Files</strong><button type="button" className="lv-link" onClick={() => api.seen(sharedProjectId, null).then(() => load(false))}>Mark all seen</button></div>
          {rows.length === 0 ? <p className="agent-muted">No files shared yet.</p> : <div role="tree" aria-label="Project files" onKeyDown={onTreeKey}>
            {rows.map((r) => {
              const st = r.entry ? statusInfo(r.entry.status) : null;
              return <button key={r.key} id={`lv-${r.key}`} type="button" role="treeitem" aria-level={r.depth + 1} aria-expanded={r.kind === 'dir' ? r.open : undefined} aria-selected={r.path === path}
                tabIndex={(focusKey || rows[0].key) === r.key ? 0 : -1} className={`lv-row ${r.path === path ? 'is-open' : ''} ${r.entry?.unseen ? 'is-unseen' : ''}`} style={{ paddingLeft: 8 + r.depth * 14 }}
                onFocus={() => setFocusKey(r.key)} onClick={() => (r.kind === 'dir' ? toggle(r.path, !r.open) : open(r.path))}>
                <span className="lv-twisty" aria-hidden="true">{r.kind === 'dir' ? (r.open ? '▾' : '▸') : ''}</span>
                <span className="lv-name">{r.name}</span>
                {r.kind === 'dir' && r.changes > 0 && <span className="lv-count" aria-label={`${r.changes} changed`}>{r.changes}</span>}
                {st?.mark && <span className={`lv-mark lv-${r.entry.status}`} aria-label={st.text}><span aria-hidden="true">{st.mark}</span><span className="lv-who">{r.entry.byName || ''}{r.entry.at ? ` · ${ago(r.entry.at, now)}` : ''}</span></span>}
                <span className="lv-sr">{st?.text ? `, ${st.text}${r.entry.byName ? ` by ${r.entry.byName}` : ''}` : ''}</span>
              </button>;
            })}
          </div>}
          {view.hidden > 0 && <p className="agent-muted lv-small">{view.hidden} file{view.hidden === 1 ? '' : 's'} not shown (keys, notes, build output).</p>}
          {isBuilder && view.bridge.withheld.length > 0 && <details className="lv-held"><summary>{view.bridge.withheld.length} held back from sharing</summary><ul>{view.bridge.withheld.map((h) => <li key={h.path}><span className="setup-path">{h.path}</span><small>{h.text}</small></li>)}</ul></details>}
          {isBuilder && view.bridge.clashes.length > 0 && <p className="app-error lv-small">Changed in Cloud and here, not overwritten: {view.bridge.clashes.join(', ')}</p>}
        </section>

        <section className="lv-file" aria-label="File">
          {!path ? <p className="agent-muted">Choose a file to read it. You can comment on a line, and send an idea to the agents.</p> : !file ? <p className="agent-muted">Loading {path}…</p> : <>
            <div className="lv-file-head">
              <strong className="setup-path">{file.path}</strong>
              <span className="agent-muted">{file.byName ? `${file.byName} · ` : ''}{ago(file.at, now)} · read-only</span>
              <button type="button" className="lv-link" onClick={() => { void copyText(fileLink(file.path, commentAt || null)).then((ok) => notify?.(ok ? 'Link copied. Paste it in the group chat.' : 'Copying did not work here.')); }}>Copy link for chat</button>
            </div>
            {file.withheld ? <p className="agent-muted">{file.withheld}</p> : file.binary ? <p className="agent-muted">This is not a text file ({file.size} bytes).</p> : file.tooLarge ? <p className="agent-muted">This file is too large to show here.</p> : <>
              <div className="lv-tabs" role="tablist" aria-label="View">
                <button role="tab" type="button" aria-selected={tab === 'file'} onClick={() => setTab('file')}>File</button>
                <button role="tab" type="button" aria-selected={tab === 'changes'} onClick={() => setTab('changes')} disabled={!file.diff}>Changes{file.diff ? ` (+${file.diff.added} −${file.diff.removed})` : ''}</button>
                {!isBuilder && !editing && view.you && file.text.length <= 50000 && <button type="button" className="lv-link" onClick={() => { setDraft(file.text); setEditing(true); setTab('file'); }}>Propose an edit</button>}
              </div>
              {tab === 'changes' && file.diff && !file.baseKnown && <p className="agent-muted lv-small">The version you saw before is no longer stored, so the whole file counts as new.</p>}
              {editing ? <div className="lv-edit">
                <label className="lv-sr" htmlFor="lv-draft">Your edit of {file.path}</label>
                <textarea id="lv-draft" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} rows={16} />
                <div className="lv-actions"><button type="button" className="button primary-button" disabled={busy || draft === file.text} onClick={sendEdit}>Send proposal</button><button type="button" className="button" onClick={() => setEditing(false)}>Cancel</button></div>
                <p className="agent-muted lv-small">{mode === 'collaborate' ? 'The builder sees the difference and decides. Nothing changes their files by itself.' : 'In Watch only a proposal is noted for the builder and never changes the build.'}</p>
              </div> : tab === 'file' ? <ol className="lv-code" aria-label={`Contents of ${file.path}`}>
                {textLines.map((t, i) => <li key={i} className={commentAt === i + 1 ? 'is-picked' : ''}>
                  <button type="button" className="lv-ln" aria-label={`Comment on line ${i + 1}`} onClick={() => setCommentAt(commentAt === i + 1 ? null : i + 1)}>{i + 1}</button>
                  <code>{t || ' '}</code>
                  {fileNotes.filter((n) => n.line === i + 1).map((n) => <span key={n.id} className="lv-bubble"><strong>{n.authorName || 'Someone'}:</strong> {n.body}</span>)}
                </li>)}
              </ol> : <ol className="lv-code lv-diff" aria-label="Changes since you last saw this file">
                {file.diff?.lines.map((l, i) => <li key={i} className={`lv-${l.kind}`}><span className="lv-ln" aria-hidden="true">{l.newLine || l.oldLine || ''}</span><span className="lv-sign" aria-hidden="true">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span><code>{l.text || ' '}</code><span className="lv-sr">{l.kind === 'add' ? ' (added)' : l.kind === 'del' ? ' (removed)' : ''}</span></li>)}
                {file.diff && file.diff.lines.length === 0 && <li className="agent-muted">No changes since you last saw it.</li>}
              </ol>}
              {commentAt && !editing && <form className="lv-comment" onSubmit={(e) => { e.preventDefault(); if (comment.trim()) void sendComment(); }}>
                <label htmlFor="lv-comment">Comment on line {commentAt}</label>
                <input id="lv-comment" value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} autoFocus />
                <button className="button primary-button" type="submit" disabled={busy || !comment.trim()}>Comment</button>
              </form>}
            </>}
          </>}
        </section>

        <section className="lv-ideas" aria-label="Ideas">
          <h3>Ideas</h3>
          <form onSubmit={(e) => { e.preventDefault(); if (idea.trim()) void sendIdea(); }}>
            <label htmlFor="lv-idea" className="lv-sr">Your idea for the agents</label>
            <textarea id="lv-idea" value={idea} maxLength={1000} rows={3} placeholder="An idea for the agents, in a few words" onChange={(e) => setIdea(e.target.value)} />
            {path && <label className="lv-check"><input type="checkbox" checked={aboutFile} onChange={(e) => setAboutFile(e.target.checked)} /> About {path}</label>}
            <button className="button primary-button" type="submit" disabled={busy || !idea.trim()}>Send idea to the agents</button>
          </form>
          <p className="agent-muted lv-small">{queueSummary(view.counts)}</p>
          <ul className="lv-queue" aria-label="Idea queue">
            {ideas.length === 0 && <li className="agent-muted">Nothing here yet.</li>}
            {ideas.map((n) => <li key={n.id} className={`lv-note lv-s-${n.status}`}>
              <div className="lv-note-top"><span className="lv-kind">{noteKindText(n.kind)}</span><span className={`lv-status lv-st-${n.status}`}>{noteStatusText(n)}</span></div>
              <p>{n.body}</p>
              <small>{mine(n) ? 'You' : n.authorName || 'Someone'}{n.path ? ` · ${n.path}` : ''}</small>
              {isBuilder && (n.status === 'waiting' || n.status === 'blocked' || n.status === 'noted') && <div className="lv-actions">
                {n.status === 'noted' && mode === 'collaborate' && <button type="button" className="button" disabled={busy} onClick={() => act(() => api.decide(sharedProjectId, n.id, 'lift'))}>Put in queue</button>}
                {n.status !== 'noted' && <button type="button" className="button" disabled={busy} onClick={() => act(() => api.decide(sharedProjectId, n.id, 'approve'), n.kind === 'edit' ? 'Edit applied to your folder.' : 'Approved.')}>{n.kind === 'edit' ? 'Apply edit' : 'Approve'}</button>}
                {n.status !== 'noted' && n.kind === 'idea' && <button type="button" className="button" disabled={busy} onClick={() => act(() => api.decide(sharedProjectId, n.id, 'managers'), 'Your Managers will place it.')}>Let Managers place it</button>}
                <button type="button" className="button" disabled={busy} onClick={() => act(() => api.decide(sharedProjectId, n.id, 'reject'))}>Decline</button>
              </div>}
            </li>)}
          </ul>
        </section>
      </div>}

    </div>
  );
}
