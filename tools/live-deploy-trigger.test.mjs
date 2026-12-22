import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Windows checks the workflow out with CRLF line endings.
const src = fs.readFileSync(path.join(root, '.github/workflows/live-server-deploy.yml'), 'utf8').replace(/\r\n/g, '\n');
const block = (event) => new RegExp(`^ {2}${event}:\\n([\\s\\S]*?)(?=^ {2}\\S)`, 'm').exec(src)?.[1] ?? '';

it('a push to main that changes only Live server tests deploys nothing to dev', () => {
  const push = block('push');
  expect(push).toMatch(/- 'apps\/live-server\/\*\*'/);
  expect(push).toMatch(/- '!apps\/live-server\/\*\*\/\*\.test\.ts'/);
  expect(push).toMatch(/- '!apps\/live-server\/\*\*\/\*\.test\.mjs'/);
  // The positive pattern comes first: GitHub applies the exclusions to what it matched.
  expect(push.indexOf("'apps/live-server/**'")).toBeLessThan(push.indexOf("'!apps/live-server/"));
});

it('pull requests still run the Live server tests when only a test changes', () => {
  const pr = block('pull_request');
  expect(pr).toMatch(/apps\/live-server\/\*\*/);
  expect(pr).not.toMatch(/!apps\/live-server/);
});
