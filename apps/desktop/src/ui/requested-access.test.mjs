import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { requestedAccess } from './live-chat.mjs';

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
