import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ATTACH_LIMITS, NOT_ATTACHABLE, refuseBeforeReading } from './attach-limits.mjs';
import { LIMITS } from '../main/attachments.ts';

const file = (size, type = '') => ({ size, type, name: 'x' });

describe('a file too large for the chat is refused before it is read', () => {
  it('uses the same limits as the main process, which checks every file it is given', () => {
    expect(ATTACH_LIMITS).toEqual(LIMITS);
  });
  it('leaves every file that some limit allows to the main process, whatever its name says', () => {
    expect(refuseBeforeReading(file(9_000_000, 'image/png'))).toBeNull();
    expect(refuseBeforeReading(file(10_000_000, 'application/pdf'))).toBeNull();
    // A name can lie: a 6 MB "notes.txt" may be a PDF, so only the main process can say no to it.
    expect(refuseBeforeReading(file(6_000_000, 'text/plain'))).toBeNull();
    expect(refuseBeforeReading({})).toBeNull();
  });
  it('says what the main process would say for a file larger than every limit', () => {
    expect(refuseBeforeReading(file(60_000_000, 'application/pdf'))).toBe('The file is too large: at most 10 MB for PDFs.');
    expect(refuseBeforeReading(file(20_000_000, 'image/jpeg'))).toBe('The file is too large: at most 5 MB for images.');
    expect(refuseBeforeReading(file(20_000_000, 'text/csv'))).toBe('The file is too large: at most 0.3 MB for text files.');
    expect(refuseBeforeReading(file(734_003_200, 'video/mp4'))).toBe(NOT_ATTACHABLE);
    expect(refuseBeforeReading(file(50_000_000, 'application/zip'))).toBe(NOT_ATTACHABLE);
    expect(refuseBeforeReading(file(50_000_000, ''))).toBe('The file is too large: at most 10 MB for PDFs, 5 MB for images and 0.3 MB for text files.');
  });
  it('is asked before the bytes are read, and the interface bundle includes it', () => {
    const src = fs.readFileSync(new URL('./Attachments.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const loop = src.slice(src.indexOf('export async function attachFiles'));
    expect(loop.indexOf('refuseBeforeReading(file)')).toBeGreaterThan(0);
    expect(loop.indexOf('refuseBeforeReading(file)')).toBeLessThan(loop.indexOf('file.arrayBuffer()'));
    const build = fs.readFileSync(new URL('../../scripts/build-ui.mjs', import.meta.url), 'utf8');
    expect(build).toContain("'./attach-limits.mjs': 'attachLimits'");
  });
});
