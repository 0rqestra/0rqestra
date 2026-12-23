import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { waitForWebPort } from './test-startup.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const children = [];
const start = args => {
  const child = spawn(process.execPath, args, {
    env: { ...process.env, PORT: '0', ORQESTRA_SUPABASE_URL: 'http://127.0.0.1:1', ORQESTRA_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  return child;
};
afterEach(async () => {
  await Promise.all(children.splice(0).map(child => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    child.once('exit', resolve);
    child.kill();
  })));
});

it('starts concurrent real servers on distinct atomically reserved ports', async () => {
  const servers = Array.from({ length: 3 }, () => start([path.resolve(here, '../../server.mjs')]));
  const ports = await Promise.all(servers.map(child => waitForWebPort(child)));
  expect(new Set(ports).size).toBe(servers.length);
  for (const port of ports) expect((await fetch(`http://127.0.0.1:${port}/app/config.js`)).status).toBe(200);
});

it('reports an allowlisted startup error without leaking raw stderr', async () => {
  const child = start(['-e', "process.stderr.write('EADDRINUSE synthetic-sensitive-config'); process.exit(1)"]);
  await expect(waitForWebPort(child)).rejects.toThrow(/^server exited 1 \(EADDRINUSE\)$/);
});
