import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIRST_LOOK_MS, LOOK_EVERY_MS, SETTLE_MS, versionIn, watchVersion } from './web-version.mjs';

// A clock, timers and a page whose visibility the test controls.
function world() {
  let t = 0;
  const timers = [];
  const listeners = new Set();
  const doc = { visibilityState: 'visible', addEventListener: (_, f) => listeners.add(f), removeEventListener: (_, f) => listeners.delete(f) };
  return {
    doc,
    listeners,
    now: () => t,
    setTimer: (f, ms) => { const timer = { f, at: t + ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { const i = timers.indexOf(timer); if (i >= 0) timers.splice(i, 1); },
    // Moves the clock on and runs the timers that are due, in order.
    async pass(ms) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        t = next.at;
        await next.f();
      }
      t = end;
    },
    async show() { for (const f of listeners) f(); await Promise.resolve(); await Promise.resolve(); },
  };
}

const config = (version) => `window.__ORQESTRA_WEB__=${JSON.stringify({ supabaseUrl: 'https://x.supabase.co', publishableKey: 'k', version })};`;

describe('the version in config.js', () => {
  it('reads the version the server names', () => {
    expect(versionIn(config('gh-1a2b3c4'))).toBe('gh-1a2b3c4');
    expect(versionIn(config('0.2.0'))).toBe('0.2.0');
    expect(versionIn('<html>Bad gateway</html>')).toBeNull();
    expect(versionIn(undefined)).toBeNull();
  });
});

describe('a newer version of the web app', () => {
  it('is looked for 10 minutes after the page loaded, then every 15 minutes, and named once', async () => {
    const w = world();
    let served = 'gh-old';
    const asked = [];
    const newer = [];
    watchVersion({ current: 'gh-old', fetchText: async (url) => { asked.push(url); return config(served); }, onNewer: (v) => newer.push(v), ...w });
    await w.pass(FIRST_LOOK_MS - 1);
    expect(asked).toEqual([]);
    await w.pass(1);
    expect(asked).toEqual(['config.js']);
    expect(newer).toEqual([]);
    served = 'gh-new';
    await w.pass(LOOK_EVERY_MS);
    expect(asked).toHaveLength(2);
    // Named once the caches in front of the server have let go of the old files.
    expect(newer).toEqual([]);
    await w.pass(SETTLE_MS - 1);
    expect(newer).toEqual([]);
    await w.pass(1);
    expect(newer).toEqual(['gh-new']);
    // Named once: no more looks after that.
    await w.pass(LOOK_EVERY_MS * 3);
    expect(asked).toHaveLength(2);
    expect(newer).toEqual(['gh-new']);
  });

  it('looks when the tab is shown again, but not in the first 10 minutes, when the cached files would still load', async () => {
    const w = world();
    const newer = [];
    let asked = 0;
    watchVersion({ current: 'gh-old', fetchText: async () => { asked += 1; return config('gh-new'); }, onNewer: (v) => newer.push(v), ...w });
    await w.pass(60_000);
    await w.show();
    expect(asked).toBe(0);
    w.doc.visibilityState = 'hidden';
    await w.pass(FIRST_LOOK_MS);
    w.doc.visibilityState = 'visible';
    await w.show();
    expect(asked).toBe(1);
    await w.pass(SETTLE_MS);
    expect(newer).toEqual(['gh-new']);
  });

  it('tries again later when the server cannot be reached, and stops when the page is done with it', async () => {
    const w = world();
    const newer = [];
    let fail = true;
    const stop = watchVersion({ current: 'gh-old', fetchText: async () => { if (fail) throw new Error('offline'); return config('gh-new'); }, onNewer: (v) => newer.push(v), ...w });
    await w.pass(FIRST_LOOK_MS);
    expect(newer).toEqual([]);
    stop();
    fail = false;
    await w.pass(LOOK_EVERY_MS * 2);
    expect(newer).toEqual([]);
    expect(w.listeners.size).toBe(0);
  });

  it('does nothing without a version to compare with (the desktop app has no config.js)', async () => {
    const w = world();
    let asked = 0;
    watchVersion({ current: undefined, fetchText: async () => { asked += 1; return ''; }, onNewer: () => {}, ...w });
    await w.pass(FIRST_LOOK_MS * 2);
    expect(asked).toBe(0);
  });
});

describe('the notice in the app', () => {
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  it('says so with a Reload button, only in the web app and not while a reply is being written', () => {
    expect(app).toContain("useEffect(()=>{const web=window.__ORQESTRA_WEB__;if(!web?.version)return undefined;return watchVersion({current:web.version,fetchText:u=>fetch(u,{cache:'no-store'}).then(r=>r.ok?r.text():''),onNewer:()=>setWebNewer(true)});},[]);");
    expect(app).toContain('{!connection&&webNewer&&!Object.values(replying).some(Boolean)&&<div className="connection-notice is-update"');
    expect(app).toContain('onClick={()=>window.location.reload()}>Reload</button>');
  });
});

describe('a newer version found just before the page is done with it', () => {
  it('is not named after the stop', async () => {
    const w = world();
    const newer = [];
    const stop = watchVersion({ current: 'gh-old', fetchText: async () => config('gh-new'), onNewer: (v) => newer.push(v), ...w });
    await w.pass(FIRST_LOOK_MS);
    stop();
    await w.pass(SETTLE_MS * 2);
    expect(newer).toEqual([]);
  });
});
