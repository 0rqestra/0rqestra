import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NARROW } from './pane-layout.mjs';

// The app on a phone or in a very narrow window (pane-layout.mjs NARROW): the sidebar is a drawer over the chat, the
// chat comes first, and the title bar switches between the chat and the tree. The layout itself was checked in a browser
// at 390 px; these keep the pieces from drifting apart.
// Windows checks the files out with CRLF line endings; the checks below are written with LF.
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const app = read('./App.jsx');
const look = read('./look.css');
const width = /max-width: (\d+)px/.exec(NARROW)?.[1];
const phoneRules = look.slice(look.indexOf(`@media (max-width:${width}px){\n  .application>.navigation`));

describe('the app on a phone', () => {
  it('uses the same width in the window and in the style sheet', () => {
    expect(width).toBe('640');
    expect(phoneRules).toMatch(/^@media \(max-width:640px\)\{\n {2}\.application>\.navigation\{position:fixed;/);
    expect(app).toContain('useState(()=>Boolean(window.matchMedia?.(NARROW).matches))');
  });

  it('opens with the drawer closed and closes it when the person goes somewhere or taps beside it', () => {
    expect(app).toContain('const [navOpen,setNavOpen]=useState(()=>initialLayout.navOpen&&!narrow);');
    expect(app).toContain('useEffect(()=>{if(narrow)setNavOpen(false);},[narrow,activeId,project.chatId,page]);');
    // Tapping the chat or project that is already open closes it too.
    expect(app).toContain("if(e.target.closest?.('.nav-chat-open,.project-button'))setNavOpen(false);");
    expect(app).toContain('{narrow&&navOpen&&<div className="nav-scrim" aria-hidden="true" onClick={()=>moveNav(false)}/>}');
    expect(phoneRules).toContain('.nav-scrim{position:fixed;inset:0;z-index:79;');
  });

  it('keeps the sidebar the person chose on a wide window', () => {
    expect(app).toContain('navOpen:narrow?readLayout(localStorage).navOpen:navOpen');
    expect(app).toContain('if(!mq.matches){let open=true;try{open=readLayout(localStorage).navOpen;}');
  });

  it('switches between the chat and the tree from the title bar in place of the side rails', () => {
    expect(app).toContain(`{narrow&&page==='project'&&shown!=='split'&&<button type="button" className="title-pane-toggle" onClick={()=>movePanes(shown==='tree'?showChat:showTree)}`);
    expect(app).toContain("aria-label={shown==='tree'?'Show Chat':'Show Tree'}");
    expect(app).toContain('const splitFits=!narrow&&(!panelsWidth||fitsSplit(panelsWidth));');
    expect(app).toContain('const shown=shownView(view,{hasTree:true,containerWidth:panelsWidth||Infinity,narrow});');
    expect(phoneRules).toContain('.pane-reveal{display:none}');
  });
});
