// Run with Electron after building. Never load main.js or real provider adapters.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-routing-'));
  try {
    const result = require('node:child_process').spawnSync(require('electron'), [__filename, dir], {
      windowsHide: true, timeout: 45000, encoding:'utf8'
    });
    if (result.error) throw result.error;
    console.log(result.stdout, result.stderr);
    assert.equal(result.status, 0);
    assert.equal(fs.readFileSync(path.join(dir,'result.txt'),'utf8'), 'passed');
    console.log('Verified isolated Electron renderer, preload and team IPC');
  } finally { fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}); }
  return;
}
const {app, BrowserWindow, ipcMain, session} = require('electron');
const root = path.resolve(__dirname, '../dist');
const tmp = process.argv[2];
app.setPath('userData', tmp);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
const {sharedLimits,recordLimits} = require('../dist/main/providers/limits-store');
const {registerTeamIpc} = require('../dist/main/team/team-ipc');
const calls = [];
const api = 'conn_scripted0001';
const fixture = (id,name,billing='subscription') => recordLimits({
  id,
  async status() {
    return {provider:id,name,billing,subscription:true,installed:true,signedIn:true,models:[{id:'sample',label:'Sample',efforts:[]}],limits:[]};
  },
  chat(request) {
    calls.push(id);
    return {stop(){},events:(async function*(){
      if(id==='claude') {
        yield {type:'failed',reason:'usage_limit',message:'Scripted limit',text:'',resetsAt:Math.floor(Date.now()/1000)+3600};
        return;
      }
      const review = request.text.includes('<orqestra-review>');
      const text = review ? '<orqestra-review>{"approved":true,"problems":[]}</orqestra-review>' :
        'Done.\n<orqestra-file path="notes.js">\nconst notes = 1;\n</orqestra-file>';
      yield {type:'completed',text,limits:[],usage:null};
    })()};
  }
},sharedLimits,()=>billing==='api');
const codex=fixture('codex','Codex'), claude=fixture('claude','Claude Code'), paid=fixture(api,'Scripted API','api');
const adapters={codex,claude,connections:{billing:()=> 'api',adapter:id=>id===api?paid:null,statuses:async()=>[await paid.status()]}};
async function renderer() {
  const h=require('react').createElement;
  const root=require('react-dom/client').createRoot(document.querySelector('#root'));
  const {PlanCard,TaskRecovery}=require('teamRun');
  const team=window.orqestra.team;
  const events=[];
  team.subscribe(({event})=>events.push(event));
  const until=async (check,label)=>{
    for(let i=0;i<200;i++){
      if(check())return;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    throw Error(label+' '+document.body.innerText.slice(0,600)+' '+JSON.stringify(events.slice(-2)));
  };
  const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes(text));
  const checkbox=text=>[...document.querySelectorAll('label')].find(l=>l.textContent.includes(text))?.querySelector('input');
  const agent=(id,name,tool,role='Builder')=>({id,name,tool,role,priority:1,model:'sample',effort:null});
  const builder=agent('builder','Ada','codex'), reviewer=agent('review','Rae','codex','Code Reviewer');
  const task={id:'task1',title:'Write notes',goal:'Write notes',role:'Builder',deliverables:['notes.js'],dependsOn:[]};
  const plan={goal:'Notes',tasks:[task]};
  const payload={mode:'team',runId:'routing-fixture',projectId:'routing-test',plan,agents:[builder,reviewer],panelTools:['codex','claude']};
  function Approval(){
    const [codexOnly,set]=require('react').useState(false);
    const preview={...payload,codexOnly};
    return h(PlanCard,{plan,assignments:[{...task,agent:builder}],preview,codexOnly,onCodexOnly:set,plannedBy:'Manager · Claude Code',onStart:()=>team.start(preview)});
  }
  root.render(h(Approval));
  const text=()=>document.body.innerText;
  const capture=async name=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));
    window.captured=false;
    console.log('fixture:'+name);
    await until(()=>window.captured,'capture '+name);
  };
  await until(()=>text().includes('Codex, Claude Code')&&text().includes('Rae'),'pool preview');
  await capture('plan');
  checkbox('Codex only').click();
  await until(()=>text().includes('Rae')&&!text().includes('Codex, Claude Code')&&!button('Start').disabled,'restricted preview');
  button('Start').click();
  const finished=()=>events.some(e=>e.type==='run-finished');
  await until(finished,'restricted run');
  if(events.filter(e=>e.type==='output'&&e.done).some(e=>e.tool!=='codex')) throw Error('provider outside restriction');
  events.length=0;
  const author=agent('author','Cam','claude');
  const paid=agent('paid','Pat','conn_scripted0001');
  paid.toolName='Scripted API';
  const blocked={...payload,runId:'recovery-test',projectId:'other-project',agents:[author,reviewer,paid],panelTools:[]};
  await team.start(blocked);
  await until(finished,'limited run');
  const reason=events.find(e=>e.reason?.kind==='usage_limit')?.reason;
  if(!reason) throw Error('missing usage failure '+JSON.stringify(events.slice(-2)));
  const statuses=await window.orqestra.chat.providers(false);
  const mountRecovery=()=>root.render(h(TaskRecovery,{task,reason,run:{status:'failed'},recovery:{
    routeRequest:blocked,onRetry:(taskId,opts)=>team.retry({...blocked,taskId,...opts})
  }}));
  mountRecovery();
  await until(()=>text().includes('Retry after reset')&&text().includes('Out of usage'),'recovery');
  if(button('Pat')||await team.metered())throw Error('metered on by default');
  root.render(h('div',{className:'composer-footer'},h(require('liveChatUI').ChatTargetPicker,{target:{provider:'auto'},statuses})));
  await until(()=>document.querySelector('.picker-button'),'picker');
  document.querySelector('.picker-button').click();
  await until(()=>button('Out of usage')?.disabled&&button('Metered API')?.disabled,'unavailable picker entries');
  await capture('picker');
  root.render(h(require('agentsUI').AgentsPage,{profiles:[{...author,agent:author}],projects:[],statuses,Icon:()=>null}));
  await until(()=>document.querySelector('.agents-item-main small')?.innerText.includes('Out of usage'),'agent list');
  const label=document.querySelector('.agents-item-main small');
  if(label.scrollWidth>label.clientWidth)throw Error('Usage label clipped');
  await capture('agents');
  root.render(h(require('addAIUI').AddAIPage,{}));
  await until(()=>checkbox('Allow metered API usage')?.disabled===false,'billing toggle');
  checkbox('Allow metered API usage').click();
  await until(()=>checkbox('Allow metered API usage').checked,'toggle on');
  await capture('billing');
  mountRecovery();
  await until(()=>button('Pat')?.textContent.includes('Metered API'),'metered option');
  await capture('recovery');
  if(events.some(e=>e.type==='run-resumed')) throw Error('automatic paid recovery');
  events.length=0;
  button('Pat').click();
  await until(finished,'explicit switch');
  if(!events.some(e=>e.type==='task'&&e.status==='done'))throw Error('recovery failed '+JSON.stringify(events.slice(-3)));
  await team.metered(false);
}
async function main(){
  await app.whenReady();
  sharedLimits.persistTo(path.join(tmp,'limits.json'));
  session.defaultSession.webRequest.onBeforeRequest((req,next)=>next({cancel:!req.url.startsWith('file:')}));
  const win=new BrowserWindow({show:false,width:1050,height:840,webPreferences:{
    preload:path.join(root,'preload/preload.js'),contextIsolation:true,sandbox:true,backgroundThrottling:false
  }});
  registerTeamIpc(event=>event.sender===win.webContents,()=>win,adapters);
  win.webContents.on('console-message',async event=>{
    const match=/^fixture:(plan|picker|agents|billing|recovery)$/.exec(event.message);
    if(!match)return;
    const screenshot=await win.webContents.capturePage();
    assert(!screenshot.isEmpty());
    fs.writeFileSync(path.join(root,'routing-'+match[1]+'.png'),screenshot.toPNG());
    await win.webContents.executeJavaScript('window.captured=true');
  });
  ipcMain.handle('chat:providers',async()=>sharedLimits.merge(await Promise.all([claude.status(),codex.status(),paid.status()])));
  ipcMain.handle('accounts:status',()=>[]);
  ipcMain.handle('connections:list',()=>[{id:api,name:'Scripted API',billing:'api'}]);
  ipcMain.handle('connections:catalog',()=>({catalog:[]}));
  const bundle=fs.readFileSync(path.join(root,'renderer/app.js'),'utf8')
    .replace('exports.PlanCard = PlanCard;', 'exports.TaskRecovery = TaskRecovery; exports.PlanCard = PlanCard;')
    .replace("require('app');})();",()=> 'window.runFixture=('+renderer.toString()+');})();');
  fs.writeFileSync(path.join(tmp,'fixture.js'),bundle);
  const html=fs.readFileSync(path.join(root,'renderer/index.html'),'utf8');
  const styles=Array.from(html.matchAll(/href="([\w-]+\.css)"/g),m=>{
    fs.copyFileSync(path.join(root,'renderer',m[1]),path.join(tmp,m[1]));
    return '<link rel="stylesheet" href="'+m[1]+'">';
  }).join('');
  fs.writeFileSync(path.join(tmp,'index.html'),'<meta charset=utf-8>'+styles+
    '<div id=root style="padding:24px; height:100vh; display:flex; flex-direction:column; justify-content:center"></div><script src=fixture.js></script>');
  await win.loadFile(path.join(tmp,'index.html'));
  await win.webContents.executeJavaScript('window.runFixture()');
  assert.deepEqual(calls,['codex','codex','claude',api,'codex']);
  fs.writeFileSync(path.join(tmp,'result.txt'),'passed');
  console.log('PASS Windows routing UI, scripted dispatches:',calls);
  win.destroy();
}
const timeout=setTimeout(()=>app.exit(2),30000);
main().then(()=>{clearTimeout(timeout);app.exit(0);},err=>{console.error(err,calls);app.exit(1);});
