import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Windows checks the workflows out with CRLF line endings.
const read = p => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const workflows = ['ci.yml', 'desktop-downloads.yml'].map(name => read(`.github/workflows/${name}`));

it('emits every required check name from an unconditional Windows/macOS matrix job', () => {
  const declared = workflows.flatMap(src => {
    const name = /^ {4}name: (.+)$/m.exec(src)?.[1];
    const systems = /^ {8}os: \[([^\]]+)\]/m.exec(src)?.[1].split(',').map(s => s.trim());
    expect(name).toContain('${{ matrix.os }}');
    expect(systems).toBeDefined();
    expect(src).not.toMatch(/^ {4}if:/m); // Job-level skips must not replace real required checks.
    return systems.map(os => name.replace('${{ matrix.os }}', os));
  });
  const rules = JSON.parse(read('.github/rulesets/main-protection.json'));
  const checks = rules.rules.find(r => r.type === 'required_status_checks').parameters.required_status_checks;
  expect(checks.map(c => c.context).sort()).toEqual(declared.sort());
  expect(checks.every(c => c.integration_id === 15368)).toBe(true);
});

it('starts both required-check workflows for every PR, including docs/database and stacked PRs', () => {
  for (const src of workflows) {
    const event = /^ {2}pull_request:([^\n]*)\n([\s\S]*?)(?=^ {2}\S|^\S|$(?![\s\S]))/m.exec(src);
    expect(event).not.toBeNull();
    expect(event[1].trim()).toBe('');
    const settings = event[2].split('\n').filter(l => l.trim() && !l.trim().startsWith('#'));
    expect(settings).toEqual([]); // No paths, branches or event-type filter can suppress the required jobs.
  }
});

it('cancels the run for a pull request commit that a new push replaced, but never a running one on main', () => {
  for (const src of workflows) {
    expect(src).toMatch(/^concurrency:\n {2}group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);
  }
});
