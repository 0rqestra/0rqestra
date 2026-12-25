import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// The Friends page side by side: with no friend chosen, the right half keeps its place with only a muted mark (as the
// Agents page), so choosing a friend does not squeeze the list. Measured in the web app at 1440 px: the list stayed
// 707 px wide before and after choosing (it went from full width to half before). Read from the source.
const page = readFileSync(new URL('./FriendsPage.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./livechat.css', import.meta.url), 'utf8');

describe('the Friends page side by side', () => {
  it('keeps the detail half in place before a friend is chosen', () => {
    expect(page).toContain("{layout === 'two' && !selected && groups.friends.length > 0 && <div className=\"fr-detail fr-detail-empty\" aria-hidden=\"true\">");
    expect(css).toContain('.fr-detail-empty{align-items:center;justify-content:center;color:var(--shell-muted);opacity:.45}');
  });
});

describe('the Add friend dialog', () => {
  it('makes Find the main button and says where a username comes from', () => {
    expect(page).toContain('<button type="submit" className="fr-primary" disabled={pending || !USERNAME_RULE.test(clean)}>Find</button>');
    expect(page).toContain('Ask your friend for their username: it is at the top of their Friends page.{me && <> Yours is <strong>@{me}</strong>.</>}');
    expect(page).toContain('<AddFriendDialog api={api} me={view.username}');
    expect(css).toContain('.fr-add-form .fr-primary{height:34px}');
  });
});

describe('the Friends page with no friends yet', () => {
  it('shows one Add friend button, in the empty list, not a second one in the header', () => {
    expect(page).toContain('const empty = groups.friends.length === 0 && !waitingForYou;');
    expect(page).toContain('{!empty && <button type="button" className="fr-add-tab" onClick={() => setAdding(true)}>Add friend</button>}');
    expect(page.match(/className="fr-add-tab"/g)).toHaveLength(1);
  });

  it('centres the empty list like the Agents page, says what friends are for and names your username', () => {
    expect(page).toContain('<h2>No friends yet</h2>');
    expect(page).toContain('<p>Add a friend with their username to build projects together and see what they make.{view.username && <> Yours is <strong>@{view.username}</strong>.</>}</p>');
    // One line at a time: Windows checks the file out with CRLF line endings.
    expect(page).toMatch(/<button type="button" className="fr-primary" onClick=\{\(\) => setAdding\(true\)\}>Add friend<\/button>\r?\n\s*<\/div> : <>/);
    expect(css).toContain('.fr-empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;max-width:420px;margin:72px auto 0;');
    expect(css).toContain('.fr-empty-icon{display:grid;place-items:center;width:52px;height:52px;border-radius:14px;');
  });
});
