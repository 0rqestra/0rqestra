import { describe, expect, it } from 'vitest';
import { PAUSE_HELP, REMIND_AFTER_MS, pauseState } from './incoming-ui.mjs';

const at = '2026-12-20T13:40:00Z';
const t = Date.parse(at);
const when = () => '13:40';

describe('the pause box', () => {
  it('offers Pause incoming when off, and says what it does and does not do', () => {
    expect(pauseState(undefined)).toMatchObject({ paused: false, button: 'Pause incoming', lines: [] });
    expect(PAUSE_HELP).toMatch(/does not stop files from being synced/);
    expect(PAUSE_HELP).toMatch(/Nobody else sees/);
    expect(PAUSE_HELP).toMatch(/Nothing is written/);
  });

  it('says since when, how many changes wait and in which areas, and offers Catch up', () => {
    const s = pauseState({ paused: true, since: at, waiting: 3, areas: ['map', 'docs'], files: [] }, { map: 'Map' }, t + 1000, when);
    expect(s).toMatchObject({ paused: true, button: 'Catch up', remind: false });
    expect(s.lines).toEqual(['Incoming is paused since 13:40.', '3 changes waiting (Map, docs).']);
    expect(pauseState({ paused: true, since: at, waiting: 1, areas: ['map'], files: [] }, { map: 'Map' }, t, when).lines[1]).toBe('1 change waiting (Map).');
    expect(pauseState({ paused: true, since: at, waiting: 0, areas: [], files: [] }, {}, t, when).lines[1]).toBe('Nothing new has arrived.');
  });

  it('reminds after two hours, in words, and never ends the pause by itself', () => {
    const base = { paused: true, since: at, waiting: 0, areas: [], files: [] };
    expect(pauseState(base, {}, t + REMIND_AFTER_MS - 1, when).remind).toBe(false);
    const late = pauseState(base, {}, t + REMIND_AFTER_MS, when);
    expect(late.remind).toBe(true);
    expect(late.paused).toBe(true);
    expect(late.lines.at(-1)).toMatch(/more than 2 hours/);
  });

  it('shows file names written with backslashes (a Windows computer) with forward slashes, spaces and åäö intact', () => {
    const s = pauseState({ paused: true, since: at, waiting: 1, areas: ['map'], files: ['map\\Kartor och skisser\\Östra delen.png', 'docs/läs mig.md'] }, {}, t, when);
    expect(s.files).toEqual(['map/Kartor och skisser/Östra delen.png', 'docs/läs mig.md']);
  });
});
