import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Text that sends people somewhere must use a name they can find: the page is called "AI accounts", and Settings has
// "Usage". Old names ("AI & Billing", "Alerts & Billing") may stay in code comments, never in what is shown. Lines are
// split on CRLF too: a Windows checkout has it, and a comment line would otherwise keep its "\r" and not be removed.
const root = fileURLToPath(new URL('..', import.meta.url));
function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
    return /\.(jsx|mjs|ts)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

describe('names of places in the app', () => {
  it('never sends people to a page by a name it no longer has', () => {
    const found = [];
    for (const path of [...files(join(root, 'ui')), ...files(join(root, 'main'))]) {
      readFileSync(path, 'utf8').split(/\r?\n/).forEach((line, i) => {
        const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, '').replace(/\{\/\*.*?\*\/\}/g, '');
        if (/AI & Billing|Alerts & Billing/.test(code)) found.push(`${path.slice(root.length).replaceAll('\\', '/')}:${i + 1}`);
      });
    }
    expect(found).toEqual([]);
  });
});
