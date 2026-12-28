// The conductor above a new, empty chat's greeting: a small figure at a music stand, drawn in the theme's own colours
// (livechat.css). Its eyes and baton follow the mouse; while the person types in the message box it looks down at its
// score, strikes up when typing starts and keeps time with the keys, and the notes on its stand fill as the message
// grows (conductor.mjs). Only decoration: hidden from screen readers, never clickable, reads nothing but where the
// pointer is and how long the message is. It stands still for people who ask for less motion, and ignores touch.
// While nobody uses the window it stops breathing and blinking, so an open window costs no CPU.
import React, { useEffect, useRef } from 'react';
import { AT_REST, STILL_AFTER, boxFocus, ease, fresh, nextChange, score, settled, stillIn, target, track, typed } from './conductor.mjs';

const VARS = { eyeX: '--cd-eye-x', eyeY: '--cd-eye-y', headX: '--cd-head-x', headY: '--cd-head-y', baton: '--cd-baton', left: '--cd-left' };
const VIEW = { width: 280, height: 246 };
const EYES = { x: 140, y: 67 }; // between the eyes, in the drawing's units: what the figure aims from

// The message box, and nothing else that takes text.
const isBox = (el) => typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement && Boolean(el.closest('.composer-wrap'));

export function ConductorFigure() {
  const ref = useRef(null);
  useEffect(() => {
    const svg = ref.current;
    if (!svg || typeof window === 'undefined') return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    const set = (name, value) => {
      const v = String(Math.round(value * 100) / 100);
      if (svg.style.getPropertyValue(name) !== v) svg.style.setProperty(name, v);
    };
    let state = fresh();
    let now = { ...AT_REST };
    let frame = 0;
    let timer = 0;
    let last = 0;
    let box = null; // the drawing's place on the screen, measured again after a resize or scroll
    // Breathing and blinking (livechat.css) stop while nobody uses the window: STILL_AFTER after the last movement of
    // the mouse or key, and at once when the window loses focus. An open window that nobody uses then costs no CPU.
    let lastStir = 0;
    let stillTimer = 0;
    const still = () => {
      const left = stillIn(lastStir, performance.now());
      if (left > 0) { stillTimer = window.setTimeout(still, left); return; }
      stillTimer = 0;
      svg.setAttribute('data-still', '');
    };
    const stir = () => {
      lastStir = performance.now();
      if (svg.hasAttribute('data-still')) svg.removeAttribute('data-still');
      if (!stillTimer) stillTimer = window.setTimeout(still, STILL_AFTER);
    };
    const onLeave = () => {
      window.clearTimeout(stillTimer);
      stillTimer = 0;
      svg.setAttribute('data-still', '');
    };
    const draw = (t) => {
      frame = 0;
      if (!box) box = svg.getBoundingClientRect();
      const figure = box.width ? { x: box.left + (EYES.x / VIEW.width) * box.width, y: box.top + (EYES.y / VIEW.height) * box.height } : null;
      const goal = target(state, figure, t);
      now = ease(now, goal, last ? Math.min(64, t - last) : 16);
      const done = settled(now, goal);
      if (done) now = { ...goal };
      for (const [key, name] of Object.entries(VARS)) set(name, now[key]);
      const wait = nextChange(state, t);
      if (!done || wait === 0) {
        last = t;
        frame = requestAnimationFrame(draw);
        return;
      }
      // Nothing moves until the next event, or until reading or pointing ends by itself.
      last = 0;
      if (wait < Infinity) timer = window.setTimeout(wake, wait);
    };
    function wake() {
      window.clearTimeout(timer);
      timer = 0;
      if (!frame) frame = requestAnimationFrame(draw);
    }
    const onMove = (e) => {
      stir();
      if (e.pointerType === 'touch') return;
      state = track(state, e.clientX, e.clientY, e.timeStamp);
      wake();
    };
    const onInput = (e) => {
      if (!isBox(e.target)) return;
      state = typed(state, e.timeStamp, e.target.value.length);
      set('--cd-score', score(state.length));
      wake();
    };
    const onFocus = (e) => {
      if (!isBox(e.target)) return;
      state = boxFocus(state, e.type === 'focusin');
      wake();
    };
    const onMoved = () => { box = null; };
    // A new chat focuses the box, and a draft may already be in it.
    const active = document.activeElement;
    if (isBox(active)) {
      state = boxFocus(state, true);
      set('--cd-score', score(active.value.length));
      wake();
    }
    if (document.hasFocus?.() === false) onLeave(); else stir();
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', stir, { passive: true });
    document.addEventListener('keydown', stir, true);
    window.addEventListener('focus', stir);
    window.addEventListener('blur', onLeave);
    document.addEventListener('input', onInput, true);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onFocus);
    window.addEventListener('resize', onMoved, { passive: true });
    window.addEventListener('scroll', onMoved, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', stir);
      document.removeEventListener('keydown', stir, true);
      window.removeEventListener('focus', stir);
      window.removeEventListener('blur', onLeave);
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onFocus);
      window.removeEventListener('resize', onMoved);
      window.removeEventListener('scroll', onMoved, { capture: true });
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.clearTimeout(stillTimer);
    };
  }, []);
  // Arms first, so the body covers where they join it. Each arm turns at its shoulder (livechat.css).
  return (
    <svg ref={ref} className="conductor-figure" viewBox={`0 0 ${VIEW.width} ${VIEW.height}`} aria-hidden="true" focusable="false">
      <g className="cf-stand">
        <path className="cf-line" d="M140 197.5V238M117.5 238H162.5"/>
        <path className="cf-desk" d="M111 168H169L176 197.5H104Z"/>
        <path className="cf-notes" d="M123 178.5H157M120.5 186.5H151.5"/>
        <path className="cf-notes-on cf-notes-1" d="M123 178.5H157"/>
        <path className="cf-notes-on cf-notes-2" d="M120.5 186.5H151.5"/>
      </g>
      <g className="cf-body">
        <g className="cf-arm cf-arm-left">
          <path d="M110.8 124.6C96 127 77 119 68.6 95.4"/>
          <circle cx="68.6" cy="95.4" r="3.8"/>
        </g>
        <g className="cf-arm cf-arm-right">
          <path d="M169.2 124.6C184 126 200 110 206.6 83.8"/>
          <path className="cf-baton" d="M206.6 83.8L244 32.8"/>
          <circle cx="206.6" cy="83.8" r="3.8"/>
          <circle className="cf-tip" cx="244" cy="32.8" r="3.4"/>
        </g>
        <rect className="cf-torso" x="109" y="102" width="62" height="60" rx="17"/>
        <path className="cf-tie" d="M131 115.5V124.5L139 120ZM149 115.5V124.5L141 120Z"/>
        <g className="cf-head">
          <rect x="114" y="44" width="52" height="47" rx="14"/>
          <g className="cf-eyes"><circle cx="130.5" cy="67" r="3.2"/><circle cx="149.5" cy="67" r="3.2"/></g>
        </g>
      </g>
    </svg>
  );
}
