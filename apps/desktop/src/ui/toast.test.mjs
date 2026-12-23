import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOAST_FADE_MS, isNotice, toastMs } from './live-chat.mjs';

const read = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

describe('toasts', () => {
  it('give a notice longer to be read than a confirmation', () => {
    expect(isNotice('Could not export the chat.')).toBe(true);
    expect(toastMs('Could not export the chat.')).toBe(7000);
    expect(toastMs('Downloaded bakery.md')).toBe(4500);
    expect(TOAST_FADE_MS).toBeLessThan(toastMs('Downloaded bakery.md'));
  });

  it('stay while the pointer is on them, and fade out before they go', () => {
    const app = read('App.jsx');
    expect(app).toContain('useEffect(()=>{setToastLeaving(false);if(!toast||toastHeld)return;const ms=toastMs(toast);const leave=setTimeout(()=>setToastLeaving(true),ms-TOAST_FADE_MS);const timer=setTimeout(()=>setToast(\'\'),ms);');
    // A new message starts over with its own entrance.
    expect(app).toContain("<div key={toast} className={`toast ${isNotice(toast)?'toast-notice':''} ${toastLeaving?'is-leaving':''}`} role=\"status\" onMouseEnter={()=>setToastHeld(true)} onMouseLeave={()=>setToastHeld(false)}>");
  });

  it('are readable and move with the translate property, so the centring transform stays', () => {
    const css = read('app.css');
    expect(css).toMatch(/\.toast\{position:fixed;[^}]*font-size:13px;[^}]*animation:toast-in /);
    expect(css).toContain('.toast.is-leaving{animation:toast-out .2s ease-in forwards}');
    expect(css).toContain('@keyframes toast-in{from{opacity:0;translate:0 10px;scale:.98}to{opacity:1;translate:0 0;scale:1}}');
    expect(read('look.css')).not.toContain('.toast.toast-notice{font-size:12px}');
  });
});
