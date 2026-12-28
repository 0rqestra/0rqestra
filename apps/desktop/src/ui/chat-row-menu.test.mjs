import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A chat from New chat is kept as a project, so its row in the sidebar had the whole project menu: Computer access,
// Connect GitHub, Add from Canvas, Confirm plans before they start and Project Settings, thirteen items for a chat.
const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const file = read('./ProjectMenu.jsx');
const menu = file.slice(file.indexOf('export function ProjectMenu('), file.indexOf('export function ChatMenu('));

describe('the menu of a chat from New chat', () => {
  it('is the menu of a chat: pin, rename, memory, a teammate and delete', () => {
    expect(menu).toContain('const chat = removesAsChat(project, link);');
    expect(menu).toContain("{chat ? 'Memory' : 'Project memory'}");
    // What a project has besides: its computer access, GitHub and Canvas, and its settings.
    const local = menu.slice(menu.indexOf('{!chat && showLocalProjectActions(web) && <>'), menu.indexOf("pick('memory')"));
    for (const item of ["pick('access')", "pick('add-repo')", "pick('canvas')"]) expect(local).toContain(item);
    const settings = menu.slice(menu.indexOf('{!chat && <>'), menu.indexOf("pick('unlink')"));
    for (const item of ["pick('confirm-plans')", "pick('settings')"]) expect(settings).toContain(item);
    // The rest is in both menus.
    for (const item of ["pick('pin')", "pick('rename')", "pick('memory')", "pick('share')", "pick('remove')"]) {
      expect(menu).toContain(item);
      expect(local).not.toContain(item);
      expect(settings).not.toContain(item);
    }
  });

  it('opens its folder once a team has worked there, as that is where the files are', () => {
    expect(menu).toContain("const worked = chat && (project.messages || []).some((m) => m?.kind === 'team');");
    expect(menu).toContain("{showLocalProjectActions(web) && (!chat || worked) && <button type=\"button\" role=\"menuitem\" onClick={pick('open')}>");
  });

  it('keeps those things where a chat still reaches them: Environment in its header, and the plan card', () => {
    const app = read('./App.jsx');
    expect(app).toContain("{!general&&<button type=\"button\" className=\"button environment-button\" onClick={()=>setDialog({kind:'environment',projectId:project.id})}");
    const env = read('./ComputerAccess.jsx');
    expect(env).toContain('{onOpen && <button type="button" className="button" onClick={onOpen}>Computer access</button>}');
    expect(env).toContain('{onGithub && <button type="button" className="button" onClick={onGithub}>Connect GitHub</button>}');
    expect(read('./TeamRun.jsx')).toContain('Start automatically</label>}');
  });
});
