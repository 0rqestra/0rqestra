// What a phone keyboard does in the fields where exact characters matter. A username is lower case and an invite
// code is copied as it is, so iOS and Android must not capitalize the first letter or "correct" the word.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// An input runs to its own "/>", past the "=>" of its handlers.
const inputs = (src, marker) => [...src.matchAll(/<input\b[\s\S]*?\/>/g)].map((m) => m[0]).filter((tag) => tag.includes(marker));

describe('the phone keyboard', () => {
  it('leaves usernames and invite codes exactly as typed', () => {
    const fields = [
      ...inputs(read('./AccountWelcome.jsx'), 'placeholder="e.g. alex_k"'),
      ...inputs(read('./FriendsPage.jsx'), 'placeholder="@username"'),
      ...inputs(read('./JoinLink.jsx'), '#join='),
    ];
    expect(fields).toHaveLength(4);
    for (const tag of fields) {
      expect(tag).toContain('autoCapitalize="none"');
      expect(tag).toContain('autoCorrect="off"');
      expect(tag).toContain('spellCheck={false}');
    }
  });

  it('offers the email keyboard for addresses and digits with autofill for the emailed code', () => {
    const account = read('./AccountWelcome.jsx');
    const emails = inputs(account, 'autoComplete="email"');
    expect(emails.length).toBeGreaterThanOrEqual(3);
    for (const tag of emails) expect(tag).toContain('type="email"');
    const [code] = inputs(account, 'autoComplete="one-time-code"');
    expect(code).toContain('inputMode="numeric"');
  });
});
