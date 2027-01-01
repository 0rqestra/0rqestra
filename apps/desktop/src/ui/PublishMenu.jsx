import React, { useCallback, useEffect, useRef, useState } from 'react';
import { askConfirm } from './Confirm.jsx';
import { copyText } from './clipboard.mjs';
import { HOST_BUSY } from './hosting-ui.mjs';
import { publishAction, publishAddress, publishIntro, publishMenu, publishState, publishVisibility, securityLine } from './publish-ui.mjs';

// Publish in the preview's header: one button, and a box with the state, the address, who can open it, a check for keys in
// the files and the button that puts it out. It asks hosting (main/hosting) for the same things as the hosting row under the
// header (HostingBar.jsx), which keeps every other control: logs, secrets, testers, versions. Hidden where there is no hosting.

const message = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const INTRO_CLOSED = 'orqestra.publish.intro-closed';

export function PublishMenu({ product, hosted, Icon, notify, canEdit = true, onPutInCloud = null }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.hosting : null;
  const team = typeof window !== 'undefined' ? window.orqestra?.team : null;
  const { projectId, shared, root } = hosted;
  const [ok, setOk] = useState(false);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [check, setCheck] = useState(null);
  // One part opened at a time inside the box: 'who' (who can open it) or 'menu' (⋮).
  const [part, setPart] = useState(null);
  const [intro, setIntro] = useState(() => { try { return localStorage.getItem(INTRO_CLOSED) !== '1'; } catch { return true; } });
  const box = useRef(null);
  const button = useRef(null);
  const latest = useRef(null);
  const say = (text) => notify?.(text);

  const load = useCallback(async () => {
    try { const v = await api.view(projectId); latest.current = v; setView(v); setError(''); } catch (e) { setError(message(e)); }
  }, [api, projectId]);

  // Looked at once, and again every few seconds while something is going on or the box is open.
  useEffect(() => {
    if (!api || !projectId) return undefined;
    let live = true;
    let timer = null;
    const tick = async () => {
      await load();
      const v = latest.current;
      const busy = v && (HOST_BUSY.includes(v.state) || ['queued', 'running'].includes(v.pending?.status));
      if (live && (busy || open)) timer = setTimeout(tick, busy ? 2000 : 10000);
    };
    api.available().then((a) => { if (live) { setOk(Boolean(a)); if (a) void tick(); } }, () => {});
    const off = api.onChanged?.((m) => { if (live && (!shared || m?.sharedProjectId === shared.sharedProjectId)) void load(); });
    return () => { live = false; clearTimeout(timer); off?.(); };
  }, [api, projectId, shared?.sharedProjectId, load, open]);

  // The files are looked through each time the box opens: they may have changed since.
  useEffect(() => {
    if (!open || !team?.publishCheck) return undefined;
    let live = true;
    setCheck({ loading: true });
    team.publishCheck(product.projectId, product.id).then((c) => { if (live) setCheck(c); }, () => { if (live) setCheck({ error: true }); });
    return () => { live = false; };
  }, [open, product.projectId, product.id, product.updatedAt]);

  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!box.current?.contains(e.target) && !e.target?.closest?.('.confirm-scrim')) setOpen(false); };
    const keys = (e) => { if (e.key === 'Escape' && box.current?.contains(document.activeElement)) { e.stopPropagation(); setOpen(false); button.current?.focus(); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', keys);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', keys); };
  }, [open]);

  if (!api || !ok) return null;
  const state = publishState(view);
  const action = publishAction(view, { canEdit, inCloud: Boolean(shared) });
  const address = publishAddress(view);
  const who = publishVisibility(view, { shared: Boolean(shared) });
  const keys = securityLine(check);
  const items = publishMenu(view, { canEdit });
  const card = publishIntro(view, product.name, { shared: Boolean(shared) });

  const act = async (work) => { setWorking(true); try { await work(); await load(); } catch (e) { setError(message(e)); } finally { setWorking(false); } };
  const publish = async () => {
    if (keys?.blocked || keys?.tone === 'busy') return;
    if (keys?.tone === 'warn' && !(await askConfirm(`Publish ${product.name} with ${keys.text.toLowerCase()}?\n\n${keys.detail}`, { confirm: 'Publish anyway', danger: true }))) return;
    const again = state.tone === 'live';
    await act(async () => { await api.request(projectId, 'deploy', root ? { root } : null, shared, product.name); say(again ? 'Updating it with the current files.' : `Publishing ${product.name}.`); });
  };
  const choose = async (choice) => {
    if (choice.current) return;
    if (choice.confirm && !(await askConfirm('Make this project public?\n\nAnyone who has its address can open it, without signing in. Only do this for something you are happy to show to everyone.', { confirm: 'Make public', danger: true }))) return;
    await act(() => api.access(projectId, choice.id));
  };
  const run = {
    open: () => act(() => api.open(projectId, product.name)),
    link: () => act(async () => { const { url } = await api.link(projectId, 1440); say(await copyText(url) ? 'Link copied. It works for 24 hours, or until you revoke it.' : `Copying did not work here. The link, for 24 hours: ${url}`); }),
    unpublish: async () => {
      if (!(await askConfirm(`Unpublish ${product.name}?\n\nIt stops running on Orqestra's servers, and nobody can open it until you publish it again.`, { confirm: 'Unpublish', danger: true }))) return;
      await act(async () => { await api.request(projectId, 'stop', null, shared); say('Unpublishing.'); });
    },
  };
  const closeIntro = () => { setIntro(false); try { localStorage.setItem(INTRO_CLOSED, '1'); } catch { /* shown again next time */ } };
  const copyAddress = async () => { if (await copyText(address.url)) say('Address copied.'); else setError('Copying did not work here. Select the address and copy it yourself.'); };

  return <span className="publish" ref={box}>
    <button ref={button} type="button" className="publish-button" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(!open); setPart(null); }}>
      {state.tone === 'live' && <i className="publish-dot" aria-hidden="true" />}Publish
    </button>
    {open && <div className="publish-pop" role="dialog" aria-label={`Publish ${product.name}`}>
      <div className="publish-head">
        <span className={`publish-state is-${state.tone}`} role="status"><i aria-hidden="true" />{state.label}</span>
        {items.length > 0 && <span className="publish-more">
          <button type="button" className="icon-button" aria-label="More publishing options" aria-haspopup="menu" aria-expanded={part === 'menu'} onClick={() => setPart(part === 'menu' ? null : 'menu')}><Icon name="more" size={16} /></button>
          {part === 'menu' && <span className="preview-more-menu" role="menu" aria-label="More publishing options">
            {items.map((item) => <button key={item.id} type="button" role="menuitem" className={item.danger ? 'danger-button' : undefined} disabled={working} onClick={() => { setPart(null); void run[item.id](); }}><span>{item.label}</span></button>)}
          </span>}
        </span>}
      </div>
      {state.detail && <p className="publish-why">{state.detail}</p>}
      {intro && state.tone === 'off' && <div className="publish-intro">
        <span className="publish-art" aria-hidden="true"><Icon name="spark" size={19} /></span>
        <div><strong>{card.title}</strong><p>{card.text}</p></div>
        <button type="button" className="icon-button" aria-label="Close the explanation" onClick={closeIntro}><Icon name="close" size={13} /></button>
      </div>}
      <div className="publish-field">
        <div className="publish-label"><span>Address</span>
          {!view?.inApp && <button type="button" className="publish-domain" disabled title="Your own domain, like padelclub.com, is not available yet."><Icon name="plus" size={12} />Add domain<b>Soon</b></button>}
        </div>
        {address.kind === 'url'
          ? <div className="publish-address"><code title={address.url}><b>{address.name}</b>{address.suffix}</code><button type="button" className="icon-button" aria-label="Copy the address" onClick={copyAddress}><Icon name="copy" size={14} /></button></div>
          : <div className="publish-address is-empty">{address.text}</div>}
      </div>
      <div className="publish-rows">
        <button type="button" className="publish-row" disabled={!who.choices.length || working} aria-expanded={who.choices.length ? part === 'who' : undefined} onClick={() => setPart(part === 'who' ? null : 'who')}>
          <Icon name={who.current === 'public' ? 'globe' : 'user'} size={15} /><span>{who.label}</span>{who.choices.length > 0 && <Icon name="chevron" size={14} />}
        </button>
        {part === 'who' && <div className="publish-choices" role="radiogroup" aria-label="Who can open it">
          {who.choices.map((c) => <button key={c.id} type="button" role="radio" aria-checked={c.current} disabled={working} onClick={() => void choose(c)}>{c.label}</button>)}
        </div>}
        {keys && <div className={`publish-row is-static is-${keys.tone}`} role={keys.tone === 'warn' ? 'status' : undefined}>
          <Icon name={keys.tone === 'warn' ? 'warning' : keys.tone === 'ok' ? 'check' : 'search'} size={15} /><span>{keys.text}{keys.detail && <small>{keys.detail}</small>}</span>
        </div>}
      </div>
      {error && <div className="publish-error" role="alert">{error}</div>}
      <div className="publish-foot">
        {action.cloudFirst && <p className="publish-why">{action.why}{onPutInCloud && <> <button type="button" className="publish-domain" onClick={() => { setOpen(false); onPutInCloud(); }}>Keep files in Orqestra Cloud…</button></>}</p>}
        <button type="button" className="publish-go" disabled={working || action.disabled || keys?.blocked || keys?.tone === 'busy'} title={keys?.blocked ? keys.text : action.why} onClick={() => void publish()}>{action.label}</button>
      </div>
    </div>}
  </span>;
}
