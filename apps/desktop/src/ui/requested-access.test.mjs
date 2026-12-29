import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { accessRequestFor, accessRequestView, requestedAccess } from './live-chat.mjs';

describe('one-request access preflight',()=>{
  it('does not request access for ordinary chat or explanations',()=>{
    for(const text of ['Explain a browser','Vad är Chrome?','Hur fungerar git?','Build a 3D visualization','Hej','How do I use Chrome?','Hur kör jag npm test?'])expect(requestedAccess(text)).toBeNull();
  });
  it('recognises direct work, browser and command requests separately',()=>{
    expect(requestedAccess('Ändra direkt i repot')).toEqual({browser:false,commands:false});
    expect(requestedAccess('Öppna Canvas i Chrome')).toEqual({browser:true,commands:false});
    expect(requestedAccess('Run npm test')).toEqual({browser:false,commands:true});
    expect(requestedAccess('Use Chrome and run npm test')).toEqual({browser:true,commands:true});
  });
});

describe('a browser word that says what to build', ()=>{
  it('asks for nothing: the three ideas in an empty chat each build a page that runs in the browser', async ()=>{
    const { START_IDEAS } = await import('./onboarding.mjs');
    expect(START_IDEAS.length).toBe(3);
    for(const idea of START_IDEAS)expect(requestedAccess(idea.text)).toBeNull();
    for(const text of ['Build a game with an HTML canvas','Make it work in the browser','Bygg ett spel som körs i webbläsaren','Build a Chrome-style tab bar'])expect(requestedAccess(text)).toBeNull();
  });
  it('still asks when the person points at a browser to use, or names their own', ()=>{
    expect(requestedAccess('Check the login page in my browser')).toEqual({browser:true,commands:false});
    expect(requestedAccess('Testa inloggningen i Chrome')).toEqual({browser:true,commands:false});
    expect(requestedAccess('Öppna webbläsaren och logga in')).toEqual({browser:true,commands:false});
    expect(requestedAccess('Use the browser to visit the site')).toEqual({browser:true,commands:false});
  });
  it('is never asked in the web app, which has no folder, commands or Chrome to give', ()=>{
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(app).toContain('if(!opts.permissionChecked&&!general&&!opts.team&&!wantsTeam(text)&&!appInfo?.web){');
  });
});

describe('what the permission card asks for when Codex would do the work',()=>{
  const status=(provider,extra={})=>({provider,installed:true,subscription:true,...extra});
  const CODEX=status('codex');const CLAUDE=status('claude');
  const agent=(name,role,tool,extra={})=>({id:name,name,role,agent:{tool,model:null,effort:null},...extra});
  const team=(...nodes)=>({nodes:[{id:'m',name:'Manager',role:'Manager'},...nodes]});
  const alone=team();
  const text='Fix the login bug directly in the repo';
  const ask=(graph,statuses,provider='auto',message=text)=>accessRequestFor(message,{graph,statuses,provider});

  it('asks for commands too when Codex is the only one that can change the files',()=>{
    const codex={needs:{browser:false,commands:true},codex:true};
    expect(ask(alone,[CODEX,CLAUDE],'codex')).toEqual(codex);
    expect(ask(alone,[CODEX],'auto')).toEqual(codex);
    expect(ask(team(agent('Bo','Developer','codex'),agent('Vera','Code Reviewer','claude')),[CODEX,CLAUDE],'claude')).toEqual(codex);
    // The Developer on Claude Code is out of usage, so the one on Codex takes it.
    expect(ask(team(agent('Bo','Developer','codex'),agent('Al','Developer','claude')),[CODEX,status('claude',{exhausted:{reset:1}})],'claude')).toEqual(codex);
  });
  it('never asks for commands nobody needs',()=>{
    const files={needs:{browser:false,commands:false},codex:false};
    expect(ask(alone,[CODEX,CLAUDE],'auto')).toEqual(files);
    expect(ask(alone,[CODEX,CLAUDE],'claude')).toEqual(files);
    expect(ask(alone,[CODEX,status('conn_abcdefghij12',{billing:'orqestra'})],'auto')).toEqual(files);
    expect(ask(team(agent('Bo','Developer','codex'),agent('Al','Developer','claude')),[CODEX,CLAUDE],'codex')).toEqual(files);
    // An agent on Codex that may not change files cannot take the work, so allowing commands would not help.
    expect(ask(team(agent('Bo','Developer','codex',{permissions:['read']})),[CODEX],'codex')).toEqual(files);
    expect(ask(alone,[CODEX],'codex','Open Canvas in Chrome')).toEqual({needs:{browser:true,commands:false},codex:false});
    expect(ask(alone,[CODEX],'codex','Hej')).toBeNull();
  });
  it('says plainly that Allow also lets Codex run commands, and what a command can reach',()=>{
    const view=accessRequestView({needs:{browser:false,commands:true},codex:true});
    expect(view.text).toContain('Codex');
    expect(view.text).toMatch(/also allows commands/);
    expect(view.text).toMatch(/only to this message/);
    expect(view.warning).toMatch(/\.env/);
    expect(view.allow).toBe('Allow edits and commands once');
    const files=accessRequestView({needs:{browser:false,commands:false},codex:false});
    expect(files.text).not.toMatch(/command/i);
    expect(files.warning).toBe('');
    expect(files.allow).toBe('Allow once');
    expect(accessRequestView({needs:{browser:true,commands:false},codex:false}).warning).toMatch(/signed in to your accounts/);
  });
  it('is what the window shows and what it sends for approval',()=>{
    const app=readFileSync(new URL('./App.jsx',import.meta.url),'utf8');
    expect(app).toContain('const asked=accessRequestFor(text,{graph,statuses:chatProviders,provider:(opts.target?effectiveTarget(opts.target,chatProviders):target).provider});');
    expect(app).toContain('const accessView=activePermission?accessRequestView(activePermission):null;');
    expect(app).toContain("allowDirect?.(request.projectId,request.needs,'once',requestId)");
  });
});
