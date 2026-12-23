import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HELP_START_OPEN, helpButtonProps, nextHelpOpen } from './help-toggle.mjs';

describe('help toggle', () => {
  it('starts hidden and flips on each press', () => {
    expect(HELP_START_OPEN).toBe(false);
    expect(nextHelpOpen(HELP_START_OPEN)).toBe(true);
    expect(nextHelpOpen(nextHelpOpen(HELP_START_OPEN))).toBe(false);
  });

  it('names the button after what pressing it does and points at the text', () => {
    expect(helpButtonProps(false, 'skills-help')).toEqual({ 'aria-label': 'Show help', 'aria-expanded': false, 'aria-controls': 'skills-help' });
    expect(helpButtonProps(true, 'skills-help')).toEqual({ 'aria-label': 'Hide help', 'aria-expanded': true, 'aria-controls': 'skills-help' });
  });

  it('puts the Agents page how-to texts behind their own toggles', () => {
    const page = readFileSync(new URL('./AgentsPage.jsx', import.meta.url), 'utf8');
    expect(page).toContain("useHelpToggle('agents-skills-help'");
    expect(page).toContain("useHelpToggle('agents-used-help'");
    expect(page).not.toContain('Choose an agent to change it');
  });

  it('starts an empty Agents page from one place, without a search, a filter and an empty list', () => {
    const page = readFileSync(new URL('./AgentsPage.jsx', import.meta.url), 'utf8');
    expect(page).toContain('const empty = !profiles.length && !current;');
    expect(page).toContain('{empty && api && <div className="agents-empty-state">');
    expect(page).toContain('{!empty && <div className="agents-body">');
    // One New agent button at a time: the empty page's own, or the heading's once there are agents.
    expect(page).toContain("{!(empty && api) && <button type=\"button\" className=\"button primary-button agents-new\"");
  });
});
