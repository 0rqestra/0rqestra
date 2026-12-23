import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// A long chat opens on its newest messages (CHAT_WINDOW in chats.mjs, tested in chats.test.mjs). Measured 2026-12-23
// in the web app with 40 projects of 300 messages: opening one took 135-212 ms before and 67-116 ms after, with
// 1,773 elements on the page instead of 6,452. Read from the source, as the window is not rendered here.
const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');

describe('a long chat in the window', () => {
  it('renders from the first shown message, with a way to the earlier ones', () => {
    expect(app).toContain('project.messages.slice(shownFrom).map(m=>');
    expect(app).toContain('{shownFrom>0&&<button type="button" className="messages-earlier" onClick={showEarlier}>Show earlier messages</button>}');
  });

  it('loads earlier messages on reaching the top and keeps the same message in view', () => {
    expect(app).toContain('if(!near&&shownFrom>0&&el.scrollTop<300)showEarlier();');
    expect(app).toContain('keepFromBottom.current=el?el.scrollHeight-el.scrollTop:null');
    expect(app).toContain('if(el&&d!=null)el.scrollTop=el.scrollHeight-d;');
  });

  it('follows to the bottom when the person sends, wherever they had scrolled', () => {
    expect(app).toContain("const lastUserId=project.messages.findLast(m=>m.kind==='user')?.id||null;");
    expect(app).toContain('if(lastUserId!==seenUser.current){seenUser.current=lastUserId;stick.current=true;setAtBottom(true);}');
  });
});
