import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AI_PLANS } from './ai-plans.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(join(here, file), 'utf8').replace(/\r\n/g, '\n');

// "My subscriptions" on AI accounts before anything is set up: five rows that each said "Not installed" twice (under the
// name and in the pill), with a "Team may use" column and a note about switches that were not there.
describe('AI accounts: the subscription rows before an AI is ready', () => {
  it('has the plan in a few words for every subscription, and says Free only where the plan is free', () => {
    for (const [tool, plan] of Object.entries(AI_PLANS)) {
      expect(plan.short, tool).toMatch(/\S/);
      // 22 characters fit the row without an ellipsis in a 900 px window (measured in the app).
      expect(plan.short.length, tool).toBeLessThanOrEqual(22);
      expect(plan.short.startsWith('Free'), tool).toBe(plan.free === true);
    }
    expect(Object.keys(AI_PLANS).sort()).toEqual(['claude', 'codex', 'copilot', 'gemini', 'kimi']);
  });

  it('shows the plan under the name until the AI is ready, and its usage once it is', () => {
    const page = read('AddAI.jsx');
    expect(page).toContain("import { AI_PLANS } from './ai-plans.mjs';");
    expect(page).toContain("const line = ready ? [tile.plan, tile.used !== null ? `${tile.used}% used` : null] : [AI_PLANS[tile.tool]?.short || tile.status];");
    expect(page).toContain("<span><strong>{tile.name}</strong><small>{line.filter(Boolean).join(' · ')}</small></span>");
    // The state is still read with the row: the pill describes the row's button.
    expect(page).toContain('aria-describedby={ready && tile.tool ? undefined : state}');
    expect(page).toContain('<span id={state} className={`ai-pill ${tile.tone}`}>{tile.status}</span>');
  });

  it('names the switch column and explains the switch only when a row has one', () => {
    const page = read('AddAI.jsx');
    expect(page).toContain("const switches = subs.some((t) => t.tone === 'is-ready' && t.tool);");
    expect(page).toContain('<h2>My subscriptions</h2>{switches && <span>Team may use</span>}</div>');
    expect(page).toContain('{switches && <p className="billing-note-line">Switched off: the AI still answers in the chat, but the team does not use it.</p>}');
    expect(page).not.toContain('<h2>My subscriptions</h2><span>Team may use</span>');
  });
});
