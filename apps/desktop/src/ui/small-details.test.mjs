import { describe, expect, it } from 'vitest';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

describe('small details that made the app feel unfinished', () => {
  it('gives every scroll area the thin, quiet scrollbar the chat has', () => {
    // Windows otherwise draws a wide grey bar with arrows in Settings, menus, code blocks and lists.
    expect(read('app.css')).toMatch(/\n\*\{scrollbar-width:thin;scrollbar-color:light-dark\([^)]*\) transparent\}/);
  });

  it('never breaks a button label over two lines ("Use / both")', () => {
    expect(read('shell.css')).toMatch(/\.shell-button\{[^}]*white-space:nowrap[^}]*\}/);
    // In a narrow chat the one-tool banner puts its button under the text instead of squeezing it.
    expect(read('look.css')).toMatch(/\.team-setup-banner\{[^}]*flex-wrap:wrap[^}]*\}\.team-setup-banner>span\{flex:1 1 260px\}/);
  });

  it('keeps Theme and Motion in General, so no Settings view is two lonely rows', () => {
    const shell = read('Shell.jsx');
    const general = shell.slice(shell.indexOf("{tab === 'general' && <>"), shell.indexOf("{tab === 'account' &&"));
    expect(general).toContain('<h4>Theme</h4>');
    expect(general).toContain('role="radiogroup" aria-label="Theme"');
    expect(general).toContain('role="radiogroup" aria-label="Motion"');
    expect(shell).not.toContain("tab === 'appearance'");
  });
});
