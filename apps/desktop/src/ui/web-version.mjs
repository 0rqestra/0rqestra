// The web app: a tab left open keeps the version it loaded, while a deploy puts a newer one on the server. The page asks
// the server for its version now and then (config.js, which is never cached) and says once that a newer one is ready,
// so the person can reload when it suits them. The app's own files are cached for 5 minutes (apps/web/server.mjs), so
// the first look is 10 minutes after the page loaded: a reload then gets the new files, not old ones from the cache.
// Cloudflare, in front of app.orqestra.se, can keep the old files as long after a deploy, so a newer version is named
// SETTLE_MS after it was first seen.

export const FIRST_LOOK_MS = 10 * 60_000;
export const LOOK_EVERY_MS = 15 * 60_000;
export const SETTLE_MS = 6 * 60_000;

// The version in config.js (window.__ORQESTRA_WEB__={...,"version":"gh-1a2b3c"}), or null.
export function versionIn(text) {
  const m = /"version":"([A-Za-z0-9._-]{1,64})"/.exec(String(text || ''));
  return m ? m[1] : null;
}

// Looks for a newer version every LOOK_EVERY_MS, and when the tab is shown again, from FIRST_LOOK_MS after the start.
// fetchText(url): the text of config.js. onNewer(version) is called once, SETTLE_MS after the newer version was first
// seen. Returns a function that stops it (also a call still waiting).
export function watchVersion({ current, fetchText, onNewer, url = 'config.js', now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, doc = globalThis.document }) {
  if (!current || typeof fetchText !== 'function') return () => {};
  const start = now();
  let timer = null;
  let stopped = false;
  let looking = false;
  const look = async () => {
    if (stopped || looking || now() - start < FIRST_LOOK_MS) return;
    looking = true;
    try {
      const version = versionIn(await fetchText(url));
      if (version && version !== current && !stopped) {
        stopped = true;
        clearTimer(timer);
        timer = setTimer(() => onNewer(version), SETTLE_MS);
      }
    } catch {
      // Offline, or the server is restarting for the deploy: the next look tries again.
    } finally {
      looking = false;
    }
  };
  const later = (ms) => {
    timer = setTimer(async () => {
      await look();
      if (!stopped) later(LOOK_EVERY_MS);
    }, ms);
  };
  later(FIRST_LOOK_MS);
  const shown = () => { if (doc?.visibilityState === 'visible') void look(); };
  doc?.addEventListener?.('visibilitychange', shown);
  return () => {
    stopped = true;
    clearTimer(timer);
    doc?.removeEventListener?.('visibilitychange', shown);
  };
}
