import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { storageChoices } from './new-project.mjs';

const read = (name) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const wizard = read('NewProject.jsx');
const css = read('livechat.css');

describe('New project: what a card needs is offered once', () => {
  it('the two storage cards that need an account have the same reason, so one Sign in serves both', () => {
    const off = storageChoices({ teams: 'signed_out' }).filter((c) => !c.available);
    expect(off.map((c) => c.id)).toEqual(['cloud', 'server']);
    expect(new Set(off.map((c) => c.reason)).size).toBe(1);
  });

  it('shows each fix once under the cards, not under every card that waits for it', () => {
    expect(wizard).toContain('const fixes = [...new Map(choices.filter((c) => !c.available).map((c) => [c.reason, c])).values()].map((c) => [c.reason, renderExtra?.(c)]).filter(([, fix]) => fix);');
    expect(wizard).toContain('</div>{fixes.map(([reason, fix]) => <React.Fragment key={reason}>{fix}</React.Fragment>)}</>;');
    expect(wizard).not.toContain('      {renderExtra?.(c)}\n');
  });

  it('keeps Change folder its own size beside the path', () => {
    expect(css).toContain('.wizard-folder>.folder-menu{flex:none}');
  });
});
