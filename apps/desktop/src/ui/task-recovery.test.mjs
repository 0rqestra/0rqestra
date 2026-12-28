// A task the reviewer did not approve shows what the reviewer asked for in its box, without a click (TeamRun.jsx
// TaskRecovery): the first finding, and how many more are under See findings. Source checks (no DOM in these tests).
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the box of a task the reviewer did not approve', () => {
  it('shows the first finding under the title until See findings opens the whole list', () => {
    const src = read('./TeamRun.jsx');
    const title = src.indexOf('<p className="recovery-title">');
    const finding = src.indexOf("{kind === 'review_rejected' && open !== 'findings' && shown.findings?.length > 0 && <p className=\"recovery-line recovery-finding\">{shown.findings[0]}");
    expect(title).toBeGreaterThan(0);
    expect(finding).toBeGreaterThan(title);
    expect(src).toContain("shown.findings.length > 1 ? ` (+${shown.findings.length - 1} more)` : ''");
    // In the text colour, not the muted one of the box's other lines.
    expect(read('./livechat.css')).toContain('.recovery-line.recovery-finding{color:var(--shell-text);line-height:1.45}');
  });
});
