import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The sidebar's sections (Pinned, Projects, Recent, as Codex has them). Read from the source, as other UI tests do.
const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');

describe('the sidebar', () => {
  it('shows Recent only when there is a chat or a project to list under it, not as an empty heading', () => {
    expect(app).toContain('{(recentProjects.length>0||otherChats.length>0)&&<><div className="nav-section-heading"><span className="nav-section-label">Recent</span></div><div className="nav-chats">{recentProjects.map(renderNavProject)}{otherChats.map(renderNavChat)}</div></>}');
    expect(app.match(/<span className="nav-section-label">Recent<\/span>/g)).toHaveLength(1);
  });

  it('keeps the hints for an empty Pinned and an empty project list', () => {
    expect(app).toContain('<p className="nav-empty">Pin a chat to keep it here.</p>');
    expect(app).toContain('Start a project: a team builds apps, sites and more.');
  });
});
