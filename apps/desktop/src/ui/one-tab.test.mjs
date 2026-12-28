// One tab of the web app in use at a time (one-tab.mjs), with a channel that delivers to the other tabs as
// BroadcastChannel does (not to the tab that sent it), and the save stamps for a tab that missed the message.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TAB_CHANNEL, WRITE_KEY, readWrite, stampWrite, watchTabs, writtenByNewer } from './one-tab.mjs';

function hub() {
  const channels = new Set();
  return () => {
    const listeners = new Set();
    const ch = {
      closed: false,
      addEventListener: (type, fn) => type === 'message' && listeners.add(fn),
      removeEventListener: (type, fn) => listeners.delete(fn),
      postMessage: (data) => { if (ch.closed) throw new Error('closed'); for (const other of channels) if (other !== ch && !other.closed) other.deliver(data); },
      deliver: (data) => { for (const fn of [...listeners]) fn({ data }); },
      close: () => { ch.closed = true; channels.delete(ch); },
    };
    channels.add(ch);
    return ch;
  };
}

function memoryStorage() {
  const items = new Map();
  return { getItem: (k) => (items.has(k) ? items.get(k) : null), setItem: (k, v) => items.set(k, String(v)) };
}

describe('one tab of the web app in use at a time', () => {
  it('hands over to the tab that opens last, once', () => {
    const open = hub();
    const taken = [];
    watchTabs({ channel: open(), id: 'a', onTakenOver: () => taken.push('a') });
    expect(taken).toEqual([]);
    watchTabs({ channel: open(), id: 'b', onTakenOver: () => taken.push('b') });
    expect(taken).toEqual(['a']);
    // A third tab takes over from b; a, already handed over, is not told again.
    watchTabs({ channel: open(), id: 'c', onTakenOver: () => taken.push('c') });
    expect(taken).toEqual(['a', 'b']);
  });

  it('ignores its own message, other messages and a tab that stopped listening', () => {
    const open = hub();
    const taken = [];
    const ch = open();
    watchTabs({ channel: ch, id: 'a', onTakenOver: () => taken.push('a') });
    ch.deliver({ type: 'open', id: 'a' });
    ch.deliver({ type: 'hello', id: 'x' });
    ch.deliver(null);
    ch.deliver({ type: 'open' });
    expect(taken).toEqual([]);
    const stop = watchTabs({ channel: open(), id: 'b', onTakenOver: () => taken.push('b') });
    stop();
    watchTabs({ channel: open(), id: 'c', onTakenOver: () => taken.push('c') });
    expect(taken).toEqual(['a']);
  });

  it('does nothing without a channel (an old browser): the save stamps still apply', () => {
    const taken = [];
    const stop = watchTabs({ channel: null, id: 'a', onTakenOver: () => taken.push('a') });
    expect(typeof stop).toBe('function');
    stop();
    expect(taken).toEqual([]);
    expect(TAB_CHANNEL).toBe('orqestra-tab');
  });

  it('hands over at the next save when a newer tab saved, as a tab that missed the message does', () => {
    const storage = memoryStorage();
    const a = { id: 'a', opened: 1000 };
    const b = { id: 'b', opened: 2000 };
    let knownA = readWrite(storage);
    expect(knownA).toBe(null);
    expect(writtenByNewer(storage, knownA, a)).toBe(false);
    knownA = stampWrite(storage, a, 1);
    expect(writtenByNewer(storage, knownA, a)).toBe(false);
    // b opens, reads the stamp and saves; a was frozen in the background and heard nothing.
    let knownB = readWrite(storage);
    expect(writtenByNewer(storage, knownB, b)).toBe(false);
    knownB = stampWrite(storage, b, 1);
    expect(knownB).toBe('2000:b:1');
    expect(writtenByNewer(storage, knownA, a)).toBe(true);
    expect(writtenByNewer(storage, knownB, b)).toBe(false);
  });

  it('lets the newer tab save over the last save an older tab made before it heard of it', () => {
    const storage = memoryStorage();
    const a = { id: 'a', opened: 1000 };
    const b = { id: 'b', opened: 2000 };
    stampWrite(storage, a, 6);
    const knownB = readWrite(storage);
    stampWrite(storage, a, 7);
    expect(writtenByNewer(storage, knownB, b)).toBe(false);
  });

  it('breaks a tie by id, and takes an unreadable stamp or storage for nothing new', () => {
    const storage = memoryStorage();
    stampWrite(storage, { id: 'b', opened: 5 }, 1);
    expect(writtenByNewer(storage, null, { id: 'a', opened: 5 })).toBe(true);
    expect(writtenByNewer(storage, null, { id: 'c', opened: 5 })).toBe(false);
    storage.setItem(WRITE_KEY, 'not a stamp');
    expect(writtenByNewer(storage, null, { id: 'a', opened: 5 })).toBe(false);
    const denied = { getItem() { throw new Error('denied'); } };
    expect(readWrite(denied)).toBe(null);
    expect(writtenByNewer(denied, null, { id: 'a', opened: 5 })).toBe(false);
  });

  it('is wired into the web app: the tab that hands over stops saving, syncing and its live work, and offers Use here', () => {
    const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const app = read('./App.jsx');
    expect(app).toContain("import {TAB_CHANNEL,watchTabs,readWrite,writtenByNewer,stampWrite} from './one-tab.mjs';");
    expect(app).toContain('let tabElsewhere=false;const thisTab={id:id(),opened:Date.now()};let tabWrites=0;let knownWrite=null;');
    expect(app).toContain('knownWrite=readWrite(globalThis.localStorage);');
    // Each save on the web checks the stamp first and stamps what it saved.
    expect(app).toContain('if(web&&(tabElsewhere||writtenByNewer(localStorage,knownWrite,thisTab))){handOver.current();return;}');
    expect(app).toContain('if(web)knownWrite=stampWrite(localStorage,thisTab,++tabWrites);');
    expect(app).toContain("useEffect(()=>{if(!window.__ORQESTRA_WEB__||typeof BroadcastChannel!=='function')return;");
    expect(app).toContain('return watchTabs({channel:new BroadcastChannel(TAB_CHANNEL),id:thisTab.id,onTakenOver:()=>handOver.current()});');
    const handOver = app.match(/handOver\.current=\(\)=>\{[\s\S]*?setElsewhere\(\{stopped:running\.length\+runs\.length>0\}\);\};/)?.[0] || '';
    expect(handOver).toContain('saveBlocked=true;tabElsewhere=true;');
    expect(handOver).toContain('window.orqestra?.sync?.attach?.(null)');
    expect(handOver).toContain('window.orqestra?.chat?.stop?.(rid)');
    expect(handOver).toContain('window.orqestra?.team?.stop?.(runId)');
    // What is still waiting is not saved: the newer tab started from what was saved before.
    expect(handOver).not.toContain('flush');
    // The notice says so when something that was running here stopped.
    expect(app).toContain('{elsewhere.stopped&&<p>What was still running here has stopped. The other tab shows it as it was when that tab opened.</p>}');
    expect(app).toContain('function sendLive(text,messages=project.messages,attachments=[],opts={}){\n    if(tabElsewhere)return;');
    expect(app).toContain('function startPlan(assistantId,plan,opts={}){\n    if(tabElsewhere)return;');
    expect(app).toContain("useEffect(()=>{const api=window.orqestra?.sync;if(!api||tabElsewhere)return;");
    expect(app).toContain('role="alertdialog" aria-modal="true" aria-labelledby="tab-elsewhere-title"');
    expect(app).toContain('<h2 id="tab-elsewhere-title">Orqestra is open in another tab</h2>');
    // Use here reloads on purpose: the page's "leave this page?" question (leave-guard.ts) is not asked.
    expect(app).toContain('autoFocus onClick={reloadOnPurpose}>Use here</button>');
    expect(read('./look.css')).toContain('.tab-elsewhere-scrim{z-index:2147483600}');
    expect(read('../../scripts/build-ui.mjs')).toContain("modules.oneTab = compile('one-tab.mjs', plain);");
  });
});
