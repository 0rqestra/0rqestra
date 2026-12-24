// The first page of a new build opens by itself (the 60-second goal): a clickable preview as soon as one exists, which
// then fills in live while the team works. Never over the chat in a narrow window, never over another preview, and
// once per project in a session.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { productToOpen } from './live-chat.mjs';

const web = (id, more = {}) => ({ id, name: id, folder: id, entry: `${id}/index.html`, kind: 'web', files: [`${id}/index.html`], updatedAt: 2, ...more });

describe('productToOpen', () => {
  it('opens a web page that appeared since the last read', () => {
    expect(productToOpen('', [web('dogfight')])).toBe('dogfight');
    expect(productToOpen('site:1', [web('site'), web('dogfight')])).toBe('dogfight');
  });

  it('opens nothing on the project\'s first read: those products were there already', () => {
    expect(productToOpen(undefined, [web('dogfight')])).toBeNull();
  });

  it('opens nothing for a page that only changed: its preview reloads by itself', () => {
    expect(productToOpen('dogfight:1', [web('dogfight', { updatedAt: 5 })])).toBeNull();
  });

  it('leaves apps and reports to the person: an app needs the sandbox started first', () => {
    expect(productToOpen('', [web('api', { kind: 'app' }), web('report', { kind: 'document' })])).toBeNull();
    expect(productToOpen('', [web('broken', { entry: '' })])).toBeNull();
  });

  it('reads ids that contain a colon', () => {
    expect(productToOpen('a:b:3', [web('a:b')])).toBeNull();
    expect(productToOpen('a:b:3', [web('a:b'), web('c:d')])).toBe('c:d');
  });

  it('survives a broken answer', () => {
    expect(productToOpen('', null)).toBeNull();
    expect(productToOpen('', [null, web('ok')])).toBe('ok');
  });
});

describe('the window opens it only where it does not take anything away', () => {
  const app = fs.readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');

  it('decides on a read during the work, once per project', () => {
    expect(app).toContain("const fresh=changed?productToOpen(before,info.products):null;if(fresh&&autoPreviewSlot.current===projectId&&!autoPreviewed.current.has(projectId)){autoPreviewed.current.add(projectId);openProduct(fresh);}");
  });

  it('allows it only while the preview fits next to the chat and nothing is open there', () => {
    expect(app).toContain("autoPreviewSlot.current=shown==='split'&&!previewId&&!general?project.id:null;");
  });
});
