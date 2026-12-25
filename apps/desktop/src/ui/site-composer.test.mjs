// The app looks like orqestra.se: the website's dark colours, its message box (a dark rounded box with a violet edge
// while you write and a round Send button) with Add, Auto and the microphone inside, and its thinking animation.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { liveActivity, STILL_THINKING_MS } from './reply-facts.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const look = read('./look.css');
const site = read('../../../web/site/site.css');
const darkOf = (css, name) => css.match(new RegExp(`--${name}:light-dark\\((#[0-9a-f]{6}),\\s*(#[0-9a-f]{6})\\)`))?.[2];

describe('the dark theme', () => {
  it('uses the website\'s colours for the page, the sidebar, cards, lines and text', () => {
    const pairs = { 'shell-bg': 'bg', 'shell-side': 'side', 'shell-card': 'card', 'shell-line': 'line', 'shell-text': 'text', 'shell-muted': 'muted' };
    for (const [app, web] of Object.entries(pairs)) expect(darkOf(look, app), app).toBe(darkOf(site, web));
    expect(darkOf(look, 'shell-bg')).toBe('#141414');
    // Hovering a row looks the same as on the website, in the sidebar too; the chosen row is a step lighter.
    expect(darkOf(look, 'shell-hover')).toBe(darkOf(site, 'hover'));
    expect(darkOf(look, 'nav-hover')).toBe(darkOf(site, 'hover'));
    expect(darkOf(look, 'nav-selected')).toBe('#2a2a2a');
  });

  it('gives the user\'s message a dark card with a thin line, like the website\'s chat', () => {
    expect(darkOf(look, 'look-bubble')).toBe(darkOf(site, 'card'));
    expect(look).toContain('.message-user{width:fit-content;background:var(--look-bubble);border:1px solid light-dark(transparent,var(--shell-line));');
  });
});

describe('the message box', () => {
  it('is the website\'s box: as round, the same resting edge, violet while you write', () => {
    const box = look.match(/\n\.composer\{[^}]*\}/)?.[0] || '';
    expect(box).toContain('border-radius:28px');
    expect(site).toMatch(/\.composer\{[^}]*border-radius:28px/);
    expect(box).toContain('border:1px solid light-dark(#dcdce0,#3a3a3a)');
    expect(site).toContain('border:1px solid light-dark(#dcdce0,#3a3a3a)');
    expect(look).toContain('.composer:focus-within{border-color:light-dark(#aaa1ea,#5a519a);');
  });

  it('is one row when there is room (Add, the text, Auto, the microphone and Send), with the buttons on their own row when narrow', () => {
    expect(look).toContain('grid-template-areas:"files files files files" "add text who act";align-items:end;');
    expect(look).toContain('.composer-footer{display:contents}');
    expect(look).toContain('.composer-footer>.attach-menu-wrap{grid-area:add}');
    expect(look).toContain('.composer-footer>.chat-target{grid-area:who;margin-left:0}');
    expect(look).toContain('.composer-footer>.composer-actions{grid-area:act;margin-left:0}');
    expect(look).toContain('@container (max-width:619px){.composer{grid-template-areas:"files files files files" "text text text text" "add . who act";');
    // The width is measured on the wrapper, since the bottom row no longer has a box of its own.
    expect(look).toMatch(/\.composer-wrap\{[^}]*container-type:inline-size/);
    expect(look).not.toContain('.composer-footer{container-type:inline-size}');
    // One line to start with, growing with the text as before.
    expect(look).toContain('.composer textarea{field-sizing:content;height:auto;min-height:36px;');
  });

  it('has a round Send button in the text colour, and a Stop square that shows on it in both themes', () => {
    expect(look).toContain('.composer .attach-button,.composer .voice-button,.send-button{width:36px;height:36px;border-radius:50%}');
    expect(look).toContain('.send-button{background:var(--shell-text);color:var(--shell-bg)}');
    expect(site).toMatch(/\.send-button\{[^}]*border-radius:50%;background:var\(--text\);color:var\(--bg\)/);
    // The square was white on the white button in the dark theme.
    expect(look).toContain('.stop-button .stop-square{background:var(--shell-bg)}');
  });

  it('keeps Add and Auto in the box', () => {
    const app = read('./App.jsx');
    const form = app.slice(app.indexOf('<form className="composer"'), app.indexOf('</form>', app.indexOf('<form className="composer"')));
    expect(form).toContain('<AttachMenu ');
    expect(form).toContain('<ChatTargetPicker ');
    expect(form).toContain('<VoiceInput ');
  });
});

describe('the thinking animation', () => {
  it('says what it does without "…", and "Still thinking" after 8 seconds, as the website does', () => {
    expect(liveActivity('Thinking', 0)).toBe('Thinking');
    expect(liveActivity('Thinking…', 1000)).toBe('Thinking');
    expect(liveActivity('Thinking', STILL_THINKING_MS)).toBe('Still thinking');
    expect(liveActivity('Writing', STILL_THINKING_MS * 2)).toBe('Writing');
    expect(liveActivity('Reading App.jsx...', 0)).toBe('Reading App.jsx');
    expect(liveActivity(null, 0)).toBe('Thinking');
    expect(read('../../../web/site/start.mjs')).toContain('Still thinking');
  });

  it('shows shimmering text and three pulsing dots instead of the turning star', () => {
    const facts = read('./ReplyFacts.jsx');
    const status = facts.slice(facts.indexOf('export function LiveStatus'), facts.indexOf('export function WhoLabel'));
    expect(status).toContain('<span className="live-dots" aria-hidden="true"><i/><i/><i/></span>');
    expect(status).not.toContain('live-spinner');
    expect(status).toContain('liveActivity(status.activity, since ? now - since : 0)');
    expect(look).toContain('animation:live-shimmer 1.8s linear infinite');
    expect(look).toContain('.live-dots i{width:6px;height:6px;border-radius:50%;background:var(--shell-muted);animation:live-dot 1.2s ease-in-out infinite}');
    expect(look).toContain('@keyframes live-dot{0%,80%,100%{opacity:.25;transform:scale(.8)}40%{opacity:1;transform:scale(1)}}');
    expect(site).toContain('@keyframes pulse{0%,80%,100%{opacity:.25;transform:scale(.8)}40%{opacity:1;transform:scale(1)}}');
    expect(look).toContain('@media (prefers-reduced-motion:reduce){.live-dots i,.live-status-activity{animation:none}');
  });
});
