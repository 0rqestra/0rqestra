import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { notModified, validators } from './not-modified.mjs';
import { waitForWebPort } from './test-startup.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

describe('validators and notModified', () => {
  const stat = { size: 3142888, mtimeMs: 1766570000123.4 };
  const { etag, modified } = validators(stat);

  it('names the file by its size and modification time, to the second for Last-Modified', () => {
    expect(etag).toMatch(/^W\/"[0-9a-z]+-[0-9a-z]+"$/);
    expect(validators({ ...stat, size: stat.size + 1 }).etag).not.toBe(etag);
    expect(validators({ ...stat, mtimeMs: stat.mtimeMs + 1000 }).etag).not.toBe(etag);
    expect(modified.getTime() % 1000).toBe(0);
  });

  it('answers 304 for the same ETag, weak or strong, in a list or as *', () => {
    expect(notModified({ 'if-none-match': etag }, etag, modified)).toBe(true);
    expect(notModified({ 'if-none-match': etag.slice(2) }, etag, modified)).toBe(true);
    expect(notModified({ 'if-none-match': `W/"other", ${etag}` }, etag, modified)).toBe(true);
    expect(notModified({ 'if-none-match': '*' }, etag, modified)).toBe(true);
    expect(notModified({ 'if-none-match': 'W/"other"' }, etag, modified)).toBe(false);
  });

  it('uses If-Modified-Since only without If-None-Match', () => {
    expect(notModified({ 'if-modified-since': modified.toUTCString() }, etag, modified)).toBe(true);
    expect(notModified({ 'if-modified-since': new Date(modified.getTime() - 1000).toUTCString() }, etag, modified)).toBe(false);
    expect(notModified({ 'if-none-match': 'W/"other"', 'if-modified-since': modified.toUTCString() }, etag, modified)).toBe(false);
    expect(notModified({ 'if-modified-since': 'not a date' }, etag, modified)).toBe(false);
    expect(notModified({}, etag, modified)).toBe(false);
  });
});

describe('the web server', () => {
  const children = [];
  afterEach(() => { for (const child of children.splice(0)) child.kill(); });

  it('sends a validator with the site\'s files and 304 when the browser already has the file, never for the page itself', async () => {
    const child = spawn(process.execPath, [path.resolve(here, '../../server.mjs')], {
      env: { ...process.env, PORT: '0', ORQESTRA_SUPABASE_URL: 'http://127.0.0.1:1', ORQESTRA_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    const base = `http://127.0.0.1:${await waitForWebPort(child)}`;
    const first = await fetch(`${base}/site.css`);
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^W\//);
    expect(first.headers.get('last-modified')).toBeTruthy();
    expect((await first.text()).length).toBeGreaterThan(0);
    const again = await fetch(`${base}/site.css`, { headers: { 'if-none-match': etag } });
    expect(again.status).toBe(304);
    expect(again.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await again.text()).toBe('');
    expect((await fetch(`${base}/site.css`, { headers: { 'if-none-match': 'W/"stale"' } })).status).toBe(200);
    const head = await fetch(`${base}/site.css`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('etag')).toBe(etag);
    const page = await fetch(`${base}/`);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('etag')).toBeNull();
  });
});
