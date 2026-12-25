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
    expect(app).toContain('const shown=shownView(view,{hasTree:true,containerWidth:panelsWidth||Infinity,narrow,chatFirst:general||touchOnly()});');
    // The chat header's own button for the other pane does the same as the title bar's, so a phone shows only one.
    expect(phoneRules).toContain('.pane-reveal,.pane-expand{display:none}');
    expect(app).toContain('className="icon-button pane-expand" title="Show workspace"');
    expect(app).toContain('className="icon-button pane-expand" title="Expand chat"');
  });

  it('has two rows above the chat, not three: Export chat moves to the title row', () => {
    // The chat header held only the Manager label and Export chat on a phone (its pane button is hidden there). It shows
    // there only for its tabs (Files, Checklist), and Export chat is in the title row, at a thumb's size on a touch screen.
    expect(app).toContain('const chatTabs=(!general&&Boolean(window.orqestra?.library))||Boolean(linkedTeam);');
    expect(app).toContain('{(!narrow||chatTabs)&&<div className="panel-header chat-header-minimal">');
    expect(app).toContain('{!narrow&&project.messages.length>0&&<button className="icon-button" title="Export chat as Markdown" aria-label="Export chat" onClick={exportChat}>');
    expect(app).toContain('<div className="project-actions">{narrow&&project.messages.length>0&&<button type="button" className="icon-button chat-export" title="Export chat as Markdown" aria-label="Export chat" onClick={exportChat}>');
    expect(look).toMatch(/@media \(hover:none\) and \(pointer:coarse\)\{[^@]*\.project-actions \.chat-export\{width:40px;height:40px\}/);
  });

  it("keeps the chat's name on one line", () => {
    expect(phoneRules).toContain('.project-header>div:first-child{min-width:0}');
    expect(phoneRules).toContain('.project-header h1{display:block;font-size:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}');
  });
});

describe('the toast on a phone', () => {
  // With left:50% and translateX(-50%), a fixed box could only be half the window wide: on a 390 px phone a toast of
  // one sentence took four lines. Centred with margins instead, it can use the window's width less 16 px a side.
  const rule = /\.toast\{[^}]*\}/.exec(read('./app.css'))?.[0] || '';
  it('is centred without halving its width', () => {
    expect(rule).toContain('left:0;right:0;margin-inline:auto;width:max-content;');
    expect(rule).toContain('max-width:min(560px,calc(100vw - 32px))');
    expect(rule).not.toContain('left:50%');
    expect(rule).not.toContain('translateX(-50%)');
  });
});

describe('fields on a phone', () => {
  // Safari on an iPhone zooms the page in when a field's text is under 16 px. The sign-in fields were 14 px and the
  // field under Settings 12.5 px. The rule's selector outweighs a field's own class rule. An iPad does the same, and
  // there the chat beside the tree wrote in 15 px, so the rule holds on every touch screen too.
  const css = read('./app.css');
  it('use 16 px text', () => {
    expect(NARROW).toBe('(max-width: 640px)');
    expect(css).toContain('@media (max-width:640px),(hover:none) and (pointer:coarse){:is(input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]),textarea,select){font-size:16px}}');
    expect(read('./look.css')).toContain('.view-split .composer textarea{font-size:15px}');
  });
});

describe('a touch screen without a mouse', () => {
  // Keyboard hints (Ctrl+U in the + menu, "↑ ↓ Choose", ↵ and the shortcuts in search) cannot be used without a keyboard.
  const search = read('./SearchDialog.jsx');
  it('shows no keyboard hints', () => {
    expect(look).toContain('@media (hover:none) and (pointer:coarse){.attach-menu kbd,.workspace-search-keys,.workspace-search-enter,.workspace-search-footer{display:none}}');
  });

  it('gets a search placeholder that fits on a phone', () => {
    expect(search).toContain("window.matchMedia?.(NARROW).matches ? 'Search chats and projects' : 'Search chats, projects and actions'");
    expect(search).toContain('placeholder={placeholder} aria-label="Search chats, projects and actions"');
  });
});

describe('the connection notice on a phone', () => {
  it('takes its own line above the page instead of covering the chat, and the web app gets its own words', () => {
    expect(read('./livechat.css')).toContain('@media (max-width:640px){.connection-notice{position:relative;top:auto;left:auto;transform:none;max-width:none;flex:none;margin:8px 12px 0;box-shadow:none}}');
    expect(app).toContain('connectionNotice({online,view:teamsView,liveSince,now:Math.max(noticeNow,Date.now()),web:Boolean(appInfo?.web)})');
  });
});

describe('a short screen, like a phone on its side', () => {
  // About 390 px high: the app's 500 px floor made it taller than the screen and cut off the box to write in.
  const block = /@media \(max-height:500px\)\{\n[\s\S]*?\n\}/.exec(look)?.[0] || '';
  it('takes the height of the screen, and the greeting of a blank chat fits above the box to write in', () => {
    expect(read('./app.css')).toContain('.application{height:100dvh;min-height:500px;');
    expect(block).toContain('.application{min-height:0}');
    expect(block).toContain('.chat-panel.is-empty>.chat-scroll{justify-content:safe center}');
    expect(block).toContain('.welcome-hello h2,.view-split .welcome-hello h2{font-size:26px}');
    // The block comes after the rules it changes (livechat.css loads before look.css).
    expect(look.indexOf(block)).toBeGreaterThan(look.indexOf('.welcome-hello h2{'));
  });
});
