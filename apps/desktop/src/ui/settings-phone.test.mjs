import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NARROW } from './pane-layout.mjs';

// Settings on a phone or in a very narrow window. Its 200 px column of sections left about 100 px for the open section,
// so the description of a setting stood one word a line beside a 220 px field that ran off the edge, and the team size
// choices did not fit. The layout was checked in a browser at 390 px; these keep the rules in place.
// Windows checks the files out with CRLF line endings; the checks below are written with LF.
const css = readFileSync(new URL('./shell.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const block = /@media \(max-width:(\d+)px\)\{\n\.settings-dialog[\s\S]*?\n\}/.exec(css);
const rules = block?.[0] || '';

describe('Settings on a phone', () => {
  it('uses the same width as the rest of the phone layout', () => {
    expect(block).not.toBeNull();
    expect(NARROW).toBe(`(max-width: ${block[1]}px)`);
  });

  it('puts the sections in a row of tabs above the open section', () => {
    expect(rules).toContain('.settings-body{flex-direction:column}');
    expect(rules).toContain('.settings-tabs{width:auto;flex-direction:row;overflow-x:auto;');
    expect(rules).toContain('.settings-tab{flex:none;white-space:nowrap}');
  });

  it('moves a wide control under its name and keeps a switch beside it', () => {
    expect(rules).toContain('.settings-row{flex-wrap:wrap;');
    expect(rules).toContain('.settings-row>span{flex:1 1 160px}');
    expect(rules).toContain('.settings-input{width:100%}');
  });

  it('stacks the three team size choices', () => {
    expect(rules).toContain('.ai-team-size .motion-options{grid-template-columns:1fr}');
  });
});
