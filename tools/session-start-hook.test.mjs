import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { message } from '../.claude/hooks/session-start.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

it('points every session at the workflow and keeps local changes', () => {
  const text = message('Edwin', 3);
  expect(text).toContain('branch Edwin, 3 uncommitted path(s)');
  expect(text).toContain('Branches and integration');
  expect(text).not.toContain('Do no ordinary development');
});

it('does not invent a clean state when git fails', () => {
  expect(message(undefined, null)).toContain('git state could not be read');
});

it('warns on the branches nobody develops on', () => {
  for (const branch of ['main', 'integration/dev']) {
    expect(message(branch, 0)).toContain(`Do no ordinary development on ${branch}`);
  }
});

it('is registered for session start and runs as a script', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  expect(settings.hooks.SessionStart[0].hooks[0].command).toContain('.claude/hooks/session-start.mjs');
  const run = spawnSync(process.execPath, [path.join(root, '.claude/hooks/session-start.mjs')], { encoding: 'utf8' });
  expect(run.status).toBe(0);
  expect(run.stdout).toContain('0rqestra session: branch');
  expect(run.stdout).not.toContain('could not be read');
});
