import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { HEADER, minifyCode } from '../scripts/minify.mjs';

const read = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8');

describe('the web build minifies its scripts', () => {
  it('keeps function and class names, which some code reads, and runs the same', () => {
    const source = `(() => {
      'use strict';
      function describeSomething(longParameterName) { return longParameterName + 1; }
      class RefusalError extends Error {}
      const anonymous = function () {};
      globalThis.out = [describeSomething.name, RefusalError.name, anonymous.name, describeSomething(41), new RefusalError('x') instanceof Error];
    })();`;
    const small = minifyCode('app.js', source);
    expect(small.startsWith(`${HEADER}\n`)).toBe(true);
    expect(small.length).toBeLessThan(source.length);
    expect(small).not.toContain('longParameterName');
    const context = {};
    vm.runInNewContext(small, context);
    expect(context.out).toEqual(['describeSomething', 'RefusalError', 'anonymous', 42, true]);
  });

  it('refuses code it cannot read, so a broken interface is never shipped', () => {
    expect(() => minifyCode('app.js', 'function (')).toThrow(/Could not minify app.js/);
  });

  it('minifies the interface after copying it, and the bridge with names kept', () => {
    expect(read('../scripts/build.mjs')).toContain('minifyInterface(path.join(out, "app.js"));');
    const vite = read('../vite.config.mts');
    expect(vite).toContain('minify: "oxc",');
    expect(vite).toContain('rolldownOptions: { output: { keepNames: true } },');
    expect(vite).toContain('sourcemap: true,');
  });
});
