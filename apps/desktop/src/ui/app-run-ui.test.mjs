import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { DOCKER_STEP_KEY, dockerCard, gameEscape, readGameMessage, frameSize, inContainer, requestProblem, saveKind, savedKind, showBody, showDockerStep, syncNativeFullscreen } from './app-run-ui.mjs';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

describe('the Docker setup card', () => {
  it('shows one thing to do in each state', () => {
    expect(dockerCard({ state: 'ready' })).toMatchObject({ tone: 'done', title: 'Docker is ready', action: null });
    expect(dockerCard({ state: 'not_running' }).action).toEqual({ kind: 'start', label: 'Start Docker' });
    expect(dockerCard({ state: 'not_installed', canInstall: true })).toMatchObject({ action: { kind: 'install', label: 'Install Docker' }, license: true });
    expect(dockerCard({ state: 'not_installed', canInstall: false }).action.kind).toBe('docs');
    expect(dockerCard({ state: 'downloading', progress: 40 })).toMatchObject({ busy: true, progress: 40, action: null });
    expect(dockerCard({ state: 'failed', message: 'No.' })).toMatchObject({ tone: 'problem', text: 'No.', action: { kind: 'check' } });
    expect(dockerCard(null).busy).toBe(true);
  });
  it('is shown once in the first-time setup, and not at all without the installed app', () => {
    const s = memory();
    expect(showDockerStep(s, true)).toBe(true);
    s.setItem(DOCKER_STEP_KEY, 'later');
    expect(showDockerStep(s, true)).toBe(false);
    expect(showDockerStep(memory(), false)).toBe(false);
  });
  it('is not shown in the customer app, which goes straight to the chat after the account', () => {
    // A website previews without Docker; the preview asks for it when an app has to run in a container (AppStage).
    const app = fs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain("{gate==='app'&&dockerStep&&appInfo&&!flavor.commercial&&<DockerWelcome ");
    const preview = fs.readFileSync(new URL('./Preview.jsx', import.meta.url), 'utf8');
    expect(preview).toMatch(/blocked && !busy && <DockerCard docker=\{docker\}/);
  });
});

describe('apps in the preview', () => {
  it('keeps the kind the user chose, and sizes the frame for phones and tablets', () => {
    const s = memory();
    expect(savedKind(s, 'p', 'a')).toBeNull();
    saveKind(s, 'p', 'a', 'api');
    saveKind(s, 'p', 'b', 'nonsense');
    expect([savedKind(s, 'p', 'a'), savedKind(s, 'p', 'b')]).toEqual(['api', null]);
    expect(frameSize('web', 'desktop', false)).toBeNull();
    expect(frameSize('web', 'phone', false)).toEqual({ width: 390, height: null });
    expect(frameSize('mobile-web', 'desktop', true)).toEqual({ width: 844, height: 390 });
    expect(['web', 'api', 'mobile-web', 'mobile-native', 'desktop'].map(inContainer)).toEqual([true, true, true, false, false]);
  });
  it('checks the tester form and shows JSON answers readably', () => {
    expect(requestProblem({ method: 'GET', path: '/items', body: '' })).toBeNull();
    expect(requestProblem({ method: 'GET', path: 'items', body: '' })).toMatch(/starts with \//);
    expect(requestProblem({ method: 'POST', path: '/items', body: '{bad' })).toMatch(/not valid JSON/);
    expect(showBody('{"a":1}', 'application/json')).toBe('{\n  "a": 1\n}');
    expect(showBody('hi', 'text/plain')).toBe('hi');
  });
});

describe('games in the preview', () => {
  it('reads only the two messages from the page script', () => {
    expect(readGameMessage({ type: 'orqestra-escape', locked: true })).toEqual({ kind: 'escape', locked: true });
    expect(readGameMessage({ type: 'orqestra-pointer-lock', locked: false })).toEqual({ kind: 'lock', locked: false });
    expect(readGameMessage({ type: 'orqestra-escape', locked: 'yes' })).toBe(null);
    expect(readGameMessage({ type: 'orqestra-picked', locked: true })).toBe(null);
    expect(readGameMessage(null)).toBe(null);
    expect(readGameMessage('orqestra-escape')).toBe(null);
  });
  it('releases the mouse before leaving fullscreen', () => {
    expect(gameEscape({ full: true, locked: true })).toBe('release');
    expect(gameEscape({ full: true, locked: false })).toBe('leave');
    expect(gameEscape({ full: false, locked: true })).toBe('release');
    expect(gameEscape({ full: false, locked: false })).toBe(null);
  });
  it('leaves preview fullscreen when native browser fullscreen exits on Escape', () => {
    expect(syncNativeFullscreen({ full: true, nativeActive: false, hasElement: false })).toEqual({ leave: false, nativeActive: false });
    expect(syncNativeFullscreen({ full: true, nativeActive: false, hasElement: true })).toEqual({ leave: false, nativeActive: true });
    expect(syncNativeFullscreen({ full: true, nativeActive: true, hasElement: false })).toEqual({ leave: true, nativeActive: false });
    expect(syncNativeFullscreen({ full: false, nativeActive: false, hasElement: false })).toEqual({ leave: false, nativeActive: false });
  });
});
