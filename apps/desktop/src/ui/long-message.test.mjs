// A long message you sent folds behind Show more, as in Claude and Gemini (LiveChat.jsx: UserText). The real app check
// is in the pull request: whether a message is long is measured in the page, which these tests cannot do.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('a long message you sent', () => {
  const chat = read('./LiveChat.jsx');
  const user = chat.slice(chat.indexOf('export function UserText('), chat.indexOf('export function MessageRewrite('));

  it('is measured, not guessed from its length, and watched as the chat changes width', () => {
    expect(user).toContain('setLong(el.scrollHeight > el.clientHeight + 2)');
    expect(user).toContain('new ResizeObserver(check)');
    expect(user).toContain('return () => watch?.disconnect();');
    expect(user).not.toMatch(/text\.length|split\('\\n'\)/);
  });

  it('opens and closes with one button that says what it does', () => {
    expect(user).toContain("className=\"message-more\" aria-expanded={open}");
    expect(user).toContain("{open ? 'Show less' : 'Show more'}");
    expect(user).toContain('{(long || open) &&');
  });

  it('is used for messages you sent, and copy and edit still get the whole text', () => {
    const app = read('./App.jsx');
    expect(app).toContain("{m.kind==='user'?<UserText text={m.text}/>:<div className=\"message-body\">{m.text}</div>}{m.kind==='user'&&<MessageActions text={m.text}");
  });

  it('shows the first lines faded, about ten lines high', () => {
    const css = read('./look.css');
    expect(css).toContain('.message-user .message-body.is-clamped{max-height:16em;overflow:hidden}');
    expect(css).toContain('mask-image:linear-gradient(to bottom,#000 55%,transparent)');
  });
});
