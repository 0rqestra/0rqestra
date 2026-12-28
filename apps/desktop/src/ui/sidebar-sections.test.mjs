import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { recentRows } from './chats.mjs';

// The sidebar's sections (Pinned, Projects, Recent, as Codex has them). Read from the source, as other UI tests do.
const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');

describe('the sidebar', () => {
  it('shows Recent only when there is a chat or a project to list under it, not as an empty heading', () => {
    expect(app).toContain('{(recentProjects.length>0||otherChats.length>0)&&<><div className="nav-section-heading"><span className="nav-section-label">Recent</span></div><div className="nav-chats">{recentRows(recentProjects,otherChats,generalProject?.lastActive).map(r=>r.kind===\'project\'?renderNavProject(r.item):renderNavChat(r.item))}</div></>}');
    expect(app.match(/<span className="nav-section-label">Recent<\/span>/g)).toHaveLength(1);
  });

  it('keeps the hints for an empty Pinned and an empty project list', () => {
    expect(app).toContain('<p className="nav-empty">Pin a chat to keep it here.</p>');
    expect(app).toContain('Start a project: a team builds apps, sites and more.');
  });

  // Measured in the app 2026-12-28: a chat from New chat started 16 px further in than a chat in Chats, and both missed
  // the heading. Now every chat title starts where Pinned and Recent do, in rows of the same height.
  it('lines up every chat with its heading, from New chat or from Chats', () => {
    const look = readFileSync(new URL('./look.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(app).toContain("className={`nav-project ${p.id===project.id&&page==='project'?'nav-project-current':''}${p.standaloneChat?' nav-project-chat':''}`}");
    expect(look).toContain('.nav-project-chat .project-color{display:none}');
    expect(look).toContain('.nav-project-chat>.project-button{padding-left:20px}');
    expect(look).toContain('.nav-chat-open{flex:1;min-width:0;text-align:left;padding:9px 10px 9px 20px;');
    expect(look).toContain('.navigation .nav-empty{margin:2px 12px 6px 20px;');
  });

  it('lists Recent by when each chat was last used, whether it came from New chat or lives in Chats', () => {
    const chats = [{ id: 'p1', name: 'Old', standaloneChat: true, lastActive: 100 }, { id: 'p2', name: 'New', standaloneChat: true, lastActive: 300 }];
    const conversations = [{ id: 'c1', title: 'Open one', current: true, updatedAt: Infinity }, { id: 'c2', title: 'Put away', updatedAt: 200 }];
    const order = (rows) => rows.map((r) => `${r.kind}:${r.item.id}`);
    // The open conversation in Chats was written in last (at 400): it comes first, then by time.
    expect(order(recentRows(chats, conversations, 400))).toEqual(['chat:c1', 'project:p2', 'chat:c2', 'project:p1']);
    // Nothing used yet: the order stays as before, the chats from New chat first.
    expect(order(recentRows([{ id: 'p3' }, { id: 'p4' }], [{ id: 'c3' }]))).toEqual(['project:p4', 'project:p3', 'chat:c3']);
    expect(recentRows(undefined, undefined)).toEqual([]);
  });
});
