# Mätskripten bakom `NIGHT_BENCHMARKS.md`

Arbetsskript från natten, sparade så att siffrorna går att göra om. De är inte städade och körs inte av CI. Kopiera varje block till en fil med samma namn i en tom mapp utanför repot, kör `node gen.mjs` och sedan:

```bash
node --experimental-transform-types --no-warnings --import ./hook.mjs <skript>.mjs <sökväg till ett utcheckat träd>
```

Mät två träd (`main` och det ändrade) på samma maskin utan annan last. Node 24.

Två hårdkodade sökvägar i `gen.mjs` och `scan.mjs` byttes mot relativa när skripten sparades. Efter bytet provkördes `n5`, `rf`, `scan`, `scale` och `prompt`; `gen`, `bench`, `n1` och `n2` är bara syntaxkontrollerade.

## `gen.mjs`

Skapar de syntetiska projekten `p1000`, `p10000` och `p50000` bredvid skripten.

```js
import fs from "node:fs"; import path from "node:path";
// n files: 60% code, 20% tests, 10% docs, 10% sql/json. ~40 files per folder, 3-4 levels, ~60 lines each.
for (const n of [1000,10000,50000]) {
  const root = `${import.meta.dirname}/p${n}`; if (fs.existsSync(root)) continue;
  const words=["user","order","billing","session","report","cache","search","index","agent","folder"];
  for (let i=0;i<n;i++){ const g=Math.floor(i/40), w=words[i%10]; const dir=`packages/pkg${String(g%25).padStart(2,"0")}/src/${words[g%10]}${g}`;
    const k=i%10; const id=k>=6&&k<8?i-6:i; const base=`${words[id%10]}Service${id}`;
    const name = k<6?`${base}.ts`:k<8?`${base}.test.ts`:k===8?`notes${i}.md`:`schema${i}.sql`;
    const imp = k>=6&&k<8 ? `import { ${base} } from "./${base}";\n` : k>0&&k<6 ? `import { ${words[(i-1)%10]}Service${i-1} } from "./${words[(i-1)%10]}Service${i-1}";\n`:"";
    let body = k===9?`create table t${i} (id int);\n`: imp+`export function ${name.split(".")[0]}(input: string): string {\n`;
    for(let l=0;l<55;l++) body+=`  const value${l} = input + "${w} line ${l} of file ${i}";\n`; body+="}\n";
    fs.mkdirSync(path.join(root,dir),{recursive:true}); fs.writeFileSync(path.join(root,dir,name),body); }
  fs.mkdirSync(path.join(root,"web/app"),{recursive:true}); fs.writeFileSync(path.join(root,"web/app/zebraTarget.ts"),"export const uniqueNeedleXyz = 1;\n");
}
```

## `hook.mjs`

Låter Node läsa trädets `.ts`-filer direkt och byter ut `electron` mot en stubbe.

```js
import { registerHooks } from "node:module"; import fs from "node:fs"; import { fileURLToPath, pathToFileURL } from "node:url"; import path from "node:path";
registerHooks({ resolve(s,c,n){ if(s==="electron") return {url:"data:text/javascript,export default {};export const app={getPath:()=>'/tmp'};",shortCircuit:true};
 if(s.startsWith(".")&&c.parentURL?.startsWith("file:")){ let p=path.resolve(path.dirname(fileURLToPath(c.parentURL)),s); if(p.endsWith(".js")&&!fs.existsSync(p)) p=p.slice(0,-3); for(const e of ["",".ts",".mjs","/index.ts"]) if(fs.existsSync(p+e)&&fs.statSync(p+e).isFile()) return {url:pathToFileURL(p+e).href,shortCircuit:true,...((p+e).endsWith(".ts")?{format:"module-typescript"}:{})}; } return n(s,c);} });
```

## `shim.mjs`

Laddar en fil ur det träd som mäts.

```js
export const load=(p)=>import(p.startsWith("/")?"."+"/../".repeat(0)+"/"+rel(p):p); import path from "node:path"; const rel=(p)=>path.relative(import.meta.dirname,p);
```

## `bench.mjs`

Fillistning, ögonblicksbild, fingeravtryck, `search_files`, resursindex, åtkomstsökning och körloggens skrivningar.

```js
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
const M=process.argv[2]+"/apps/desktop/src/main/"; const only=process.argv[3]; const B=import.meta.dirname;
const im=(p)=>import("./shim.mjs").then(x=>x.load(M+p));
const med=(a)=>a.sort((x,y)=>x-y)[a.length>>1];
const t=async(name,fn,reps=9)=>{ if(only&&!name.match(only))return; const xs=[];let r;await fn();for(let i=0;i<reps;i++){const s=performance.now();r=await fn();xs.push(performance.now()-s);} const lo=Math.min(...xs),hi=Math.max(...xs); console.log(`${name}\t${med(xs).toFixed(1)} ms\t[${lo.toFixed(1)}-${hi.toFixed(1)}]\t${r??""}`)};
// longest stretch the event loop is blocked while fn runs
const block=async(fn)=>{let last=performance.now(),max=0,stop=false;const tick=()=>{const n=performance.now();max=Math.max(max,n-last);last=n;if(!stop)setImmediate(tick)};setImmediate(tick);await new Promise(r=>setImmediate(r));last=performance.now();const r=await fn();await new Promise(r=>setImmediate(r));stop=true;return [max,r]};
const tb=async(name,fn,reps=7)=>{ if(only&&!name.match(only))return; const xs=[];let r;await fn();for(let i=0;i<reps;i++){const [m,q]=await block(fn);xs.push(m);r=q} console.log(`${name} (longest block)\t${med(xs).toFixed(1)} ms\t[${Math.min(...xs).toFixed(1)}-${Math.max(...xs).toFixed(1)}]\t${r??""}`)};
const {listFiles}=await im("team/workspace.ts"); const {snapshotFolder}=await im("work-changes.ts");
const {TOOLS}=await im("tool-engine/tools.ts"); const {WorkspaceGuard}=await im("tool-engine/guard.ts");
const {ResourceIndex,indexableWorkspaceFiles}=await im("workspace/resource-index.ts"); const {VirtualResources}=await im("workspace/virtual-resources.ts");
const {AccessService}=await im("access/access-service.ts"); const {AccessStore}=await im("access/access-store.ts");
const {fingerprint}=await im("team/graph.ts"); const {ChangeLedger}=await im("access/change-ledger.ts");
for(const n of [1000,10000,50000]){ const root=`${B}/p${n}`;
 await t(`listFiles200 ${n}`,()=>listFiles(root).length); await t(`listFiles5000 ${n}`,()=>indexableWorkspaceFiles(root).length);
 await t(`snapshotFolder ${n}`,()=>snapshotFolder(root).files.size); await t(`fingerprint ${n}`,()=>fingerprint(root,null).slice(0,8));
 const ctx={guard:new WorkspaceGuard(root),step(){},areas:{read(){}},signal:new AbortController().signal}; const tool=(k)=>TOOLS.find(x=>x.spec.name===k);
 const s=(p)=>async()=>(await tool("search_files").run({pattern:p},ctx)).content.slice(0,110).replace(/\n/g," | ");
 await t(`tool search rare ${n}`,s("uniqueNeedleXyz"),5); await tb(`tool search rare ${n}`,s("uniqueNeedleXyz"),5); await t(`tool search common ${n}`,s("userService"),5);
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"b-")); const real=fs.realpathSync(root); const store=new AccessStore(tmp); const acc=new AccessService(store,()=>real);
 const src=()=>[{id:"app",resources:new VirtualResources({projectId:"one",source:"app",purpose:"team-run",location:{kind:"app",id:"w1"},dir:real},acc),paths:new Set(indexableWorkspaceFiles(real))}];
 const ix=new ResourceIndex(); const h=(q)=>()=>ix.search(src(),q).map(x=>x.ref.split("/").pop()+":"+x.relatedTests.length+x.dependencies.length).join(",").slice(0,110);
 await t(`index cold symbol ${n}`,()=>new ResourceIndex().search(src(),"symbol:userService10").length,3);
 await t(`index path hint ${n}`,h("path:Fix the user service so billing reports load"),5); await t(`index symbol warm ${n}`,h("symbol:userService10"),5); await t(`index plain warm ${n}`,h("user service"),3);
 store.addFolder("one",real); store.setAgent("one","a",{read:true}); await t(`access.search rare ${n}`,()=>acc.search("one","a","A","uniqueNeedleXyz").label&&acc.search("one","a","A","uniqueNeedleXyz").content.slice(0,60),3);
 fs.rmSync(tmp,{recursive:true,force:true}); }
// ledger: an existing project with R finished runs, then one run of 6 tasks: 60 events (as access-service records them)
for(const R of [5,30,100]){ let wrote=0; const o=fs.writeFileSync; const oa=fs.appendFileSync; fs.writeFileSync=(f,d,...a)=>{wrote+=d.length;return o(f,d,...a)}; fs.appendFileSync=(f,d,...a)=>{wrote+=d.length;return oa(f,d,...a)};
 const text="Changed the billing report so \"totals\" load.\n".repeat(66); const dir=fs.mkdtempSync(path.join(os.tmpdir(),"l-"));
 const seed=()=>{fs.rmSync(path.join(dir,"p.details"),{recursive:true,force:true});const runs={};for(let r=0;r<R;r++)runs["r"+r]={tasks:{},checks:[],finished:"done",results:Object.fromEntries(Array.from({length:6},(_,i)=>["t"+i,{summary:text.slice(0,1500)}])),details:Array.from({length:40},(_,i)=>({at:"2026-01-01T00:00:00.000Z",taskId:"t"+i%6,kind:"work",text}))};o(path.join(dir,"p.json"),JSON.stringify({version:1,seq:0,files:[],runs}))};
 let max=0,inner=0; {seed();const x=performance.now();new ChangeLedger(dir).entries("p");console.log("first load after update (once)",(performance.now()-x).toFixed(0),"ms");} await t(`ledger 60 events after ${R} runs`,()=>{seed();max=0;const l=new ChangeLedger(dir);l.entries("p");wrote=0;inner=performance.now();for(let i=0;i<60;i++){const s=performance.now();if(i%2)l.detail("p","new",{at:"x",taskId:"t1",kind:"work",text});else l.task("p","new","t"+i%6,{status:"working"});max=Math.max(max,performance.now()-s)};return `events only ${(performance.now()-inner).toFixed(1)} ms, written ${(wrote/1e6).toFixed(2)} MB, slowest event ${max.toFixed(1)} ms, details ${l.runRecord("p","new").details.length}`},5);
 fs.rmSync(dir,{recursive:true,force:true}); fs.writeFileSync=o; fs.appendFileSync=oa; }
```

## `n5.mjs`

Första indexsökningen (längsta blockering) och omdöpningar.

```js
import "./hook.mjs"; import path from "node:path"; import fs from "node:fs"; import os from "node:os";
// First search of a resource index (longest time the event loop is blocked) and rename detection, on one tree.
const M=process.argv[2]+"/apps/desktop/src/main/"; const im=p=>import("./"+path.relative(import.meta.dirname,M+p));
const med=a=>a.sort((x,y)=>x-y)[a.length>>1];
const timed=async fn=>{let last=performance.now(),max=0,stop=false;const tick=()=>{const n=performance.now();max=Math.max(max,n-last);last=n;if(!stop)setImmediate(tick)};setImmediate(tick);await new Promise(r=>setImmediate(r));last=performance.now();const s=performance.now();const r=await fn();const total=performance.now()-s;await new Promise(r=>setImmediate(r));stop=true;return [total,max,r]};
const {ResourceIndex,indexableWorkspaceFiles}=await im("workspace/resource-index.ts"); const {VirtualResources}=await im("workspace/virtual-resources.ts");
const {AccessService}=await im("access/access-service.ts"); const {AccessStore}=await im("access/access-store.ts");
for(const n of [1000,10000]){ const root=fs.realpathSync(import.meta.dirname+"/p"+n); const acc=new AccessService(new AccessStore(fs.mkdtempSync(path.join(os.tmpdir(),"n5-"))),()=>root);
 const src=()=>[{id:"app",resources:new VirtualResources({projectId:"one",source:"app",purpose:"team-run",location:{kind:"app",id:"w1"},dir:root},acc),paths:new Set(indexableWorkspaceFiles(root))}];
 const sliced=typeof new ResourceIndex().find==="function"; const T=[],B=[]; let hits;
 for(let i=0;i<3;i++){const ix=new ResourceIndex(); const [t,b,r]=await timed(()=>sliced?ix.find(src,"symbol:userService10"):ix.search(src(),"symbol:userService10")); T.push(t);B.push(b);hits=r.length;}
 console.log(`first index search, ${n} files: total ${med(T).toFixed(0)} ms, longest block ${med(B).toFixed(0)} ms, hits ${hits}`); }
const sync=await im("workspace/workspace-sync.ts");
// As the code did it before findRenames: each removed file looked through every added one.
const before=(removed,added,was,is)=>{const left=new Set(added);const out=[];for(const from of removed){const h=was(from);const to=[...left].find(rel=>is(rel)===h);if(!to)continue;left.delete(to);out.push({from,to});}return out;};
for(const n of [500,2000,5000]){ const removed=Array.from({length:n},(_,i)=>"old/f"+i+".ts"), added=Array.from({length:n},(_,i)=>"new/f"+i+".ts"); const base=new Map(removed.map((r,i)=>[r,"h"+i])), local=new Map(added.map((r,i)=>[r,"h"+i]));
 const fn=sync.findRenames??before; const x=[]; let out; for(let i=0;i<3;i++){const s=performance.now();out=fn(removed,added,r=>base.get(r),r=>local.get(r));x.push(performance.now()-s);} console.log(`renames, ${n} files moved: ${med(x).toFixed(0)} ms (${out.length} found)`); }
```

## `rf.mjs`

Uppdatering av körmappen.

```js
import {load} from "./shim.mjs"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; const M=process.argv[2]+"/apps/desktop/src/main/"; const med=a=>a.sort((x,y)=>x-y)[a.length>>1];
const {refreshRunFolder}=await load(M+"workspace/run-folder.ts"); const {AccessService}=await load(M+"access/access-service.ts"); const {AccessStore}=await load(M+"access/access-store.ts");
for(const n of [1000,10000,50000]){ const d=fs.mkdtempSync(path.join(os.tmpdir(),"rf-")); const shared=import.meta.dirname+"/p"+n, run=d+"/run"; const acc=new AccessService(new AccessStore(d),()=>run);
 const o=()=>({shared,run,record:d+"/rec.json",delivery:rel=>acc.deliveryState("p",rel,shared),during:{keep:()=>false}}); const s0=performance.now(); refreshRunFolder(o()); const first=performance.now()-s0;
 const names=fs.readdirSync(run+"/packages/pkg00/src",{recursive:true}).filter(f=>/\.(ts|md|sql)$/.test(f)).slice(0,200); acc.recordFiles("p","r","t","k","A",names.map(f=>"packages/pkg00/src/"+f));
 await new Promise(r=>setTimeout(r,2500)); refreshRunFolder(o()); const x=[]; for(let i=0;i<5;i++){const s=performance.now();refreshRunFolder(o());x.push(performance.now()-s)} console.log(n,"first",first.toFixed(0),"ms; nothing changed, median",med(x).toFixed(0),"ms",`[${Math.min(...x).toFixed(0)}-${Math.max(...x).toFixed(0)}]`); fs.rmSync(d,{recursive:true}); }
```

## `scan.mjs`

Ignoreringsregler.

```js
import {load} from "./shim.mjs"; import fs from "node:fs"; const M=process.argv[2]+"/apps/desktop/src/main/"; const {scanWorkspace}=await load(M+"workspace/sync-policy.ts"); const crypto=await import("node:crypto");
const real=fs.readFileSync(process.argv[2]+"/.gitignore","utf8"); const node="logs\n*.log\nnpm-debug.log*\n.pnpm-debug.log*\nreport.[0-9]*.json\npids\n*.pid\n*.seed\nlib-cov\ncoverage\n*.lcov\n.nyc_output\n.grunt\nbower_components\n.lock-wscript\nbuild/Release\nnode_modules/\njspm_packages/\nweb_modules/\n*.tsbuildinfo\n.npm\n.eslintcache\n.stylelintcache\n.node_repl_history\n*.tgz\n.yarn-integrity\n.env\n.env.*\n!.env.example\n.cache\n.parcel-cache\n.next\nout\n.nuxt\ndist\n.temp\n.serverless/\n.fusebox/\n.dynamodb/\n.tern-port\n.vscode-test\n.pnp.*\n"; 
for(const [name,ign] of [["repo .gitignore",real],["typical Node .gitignore (42 rules)",node],["edge","*.md\n!notes8.md\ncache*/\n/packages/pkg0[0-3]/**\n!packages/pkg01\nuser?/x\n"]]) for(const n of [1000,10000,50000]){const r=import.meta.dirname+"/p"+n; fs.writeFileSync(r+"/.gitignore",ign); const x=[];let q; scanWorkspace(r); for(let i=0;i<7;i++){const s=performance.now();q=scanWorkspace(r);x.push(performance.now()-s)} x.sort((a,b)=>a-b); console.log(name,n,x[3].toFixed(0),"ms",`[${x[0].toFixed(0)}-${x[6].toFixed(0)}]`,q.files.length,crypto.createHash("md5").update(JSON.stringify([q.files.map(f=>f.rel),q.skipped])).digest("hex").slice(0,8)); fs.rmSync(r+"/.gitignore")}
```

## `scale.mjs`

Hur stor del av projektet en plan får peka på och en agent får när den frågar.

```js
// share of a project's files a plan may refer to / an agent gets when it asks, and time of one lookup
const R=process.argv[2]; const M=R+"/apps/desktop/src/main/"; const {load}=await import("./shim.mjs");
const {resolveNeed}=await load(M+"team/context-request.ts"); const W=await load(M+"team/workspace.ts"); const {parsePlan}=await load(M+"team/plan.ts");
const plan=parsePlan({goal:"g",tasks:[{id:"t1",title:"a",role:"Builder",goal:"g",dependsOn:[],deliverables:["new.md"]}]},["Builder"]);
for(const n of [1000,10000,50000]){ const root=import.meta.dirname+"/p"+n; const all=W.listFiles(root,1e6,{depth:12}); const pick=all.filter((_,i)=>i%Math.ceil(all.length/500)===0); const ts=[]; let ok=0;
 for(const f of pick){const s=performance.now(); const r=resolveNeed(plan,plan.tasks[0],{kind:"file",ref:f,task:null,why:""},root,new Map(),5000); ts.push(performance.now()-s); if(r.kind==="provided")ok++;}
 ts.sort((a,b)=>a-b); console.log(n,`provided ${ok}/${pick.length}`,`median ${ts[ts.length>>1].toFixed(2)} ms`); }
```

## `prompt.mjs`

Planerarens prompt. Raderna `base` och `../wt/perf/apps/web` pekar på mappar som inte följer med; bortse från dem.

```js
import {load} from "./shim.mjs"; const R=process.argv[2],M=R+"/apps/desktop/src/main/team/"; const {listFiles}=await load(M+"workspace.ts"); const {plannerPromptParts}=await load(M+"planner.ts"); const n=process.argv[3]?201:200;
for(const r of ["p1000","p10000","base","../wt/perf/apps/web"]){const p=plannerPromptParts("Fix the billing report totals.",{id:"p",name:"Pia",role:"Planner"},[{name:"Bob",role:"Builder",ready:true}],listFiles(import.meta.dirname+"/"+r,n));console.log(r,"planner prompt",p.stable.length+p.text.length,"chars, varying part",p.text.length)}
```

## `n1.mjs`

Slutkontrollerna som de gjordes före ändringen (körs mot `main`).

```js
import "./hook.mjs"; import path from "node:path"; const M=process.argv[2]+"/apps/desktop/src/main/"; const im=p=>import("./"+path.relative(import.meta.dirname,M+p));
// The integration check and the unused check, as runner.ts did them before: every file of a 10,001-file project.
const med=a=>a.sort((x,y)=>x-y)[a.length>>1]; const {listFiles,readFiles}=await im("team/workspace.ts"); const {integrationCheck}=await im("team/execution.ts"); const {unusedFiles}=await im("team/unused.ts");
for(const n of [1000,10000]) for(const max of [2000,1e6]){ const root=import.meta.dirname+"/p"+n; const A=[],B=[]; let r,f; for(let i=0;i<3;i++){let s=performance.now(); f=listFiles(root,max); const w=f.find(x=>x.endsWith("userService0.ts")); const read=p=>readFiles(root,[p],Number.MAX_SAFE_INTEGER)[0]?.content??null; const real=new Map(f.map(x=>[x.toLowerCase(),x])); r=integrationCheck({files:f,read:p=>read(real.get(p.toLowerCase())??p),written:new Map([[w.toLowerCase(),"t1"]])}); A.push(performance.now()-s); s=performance.now(); unusedFiles({files:f,read,created:new Set([w])}); B.push(performance.now()-s);} console.log(n,"limit",max,"files seen",f.length,"integration",med(A).toFixed(0),"ms unused",med(B).toFixed(0),"ms",r.state,r.checked); }
```

## `n2.mjs`

Slutkontrollerna efter ändringen (kräver koden från PR 686).

```js
import "./hook.mjs"; import path from "node:path"; const M=process.argv[2]+"/apps/desktop/src/main/"; const im=p=>import("./"+path.relative(import.meta.dirname,M+p));
// After: list, integration check and unused check in slices. Total time, and the longest time the event loop was blocked.
const med=a=>a.sort((x,y)=>x-y)[a.length>>1]; const {projectFiles}=await im("team/project-files.ts"); const {integrationSteps}=await im("team/execution.ts"); const {unusedSteps}=await im("team/unused.ts"); const {inSlices}=await im("slices.ts");
const timed=async fn=>{let last=performance.now(),max=0,stop=false;const tick=()=>{const n=performance.now();max=Math.max(max,n-last);last=n;if(!stop)setImmediate(tick)};setImmediate(tick);await new Promise(r=>setImmediate(r));last=performance.now();const s=last;const r=await fn();const t=performance.now()-s;await new Promise(r=>setImmediate(r));stop=true;return [t,max,r]};
for(const n of [1000,10000,50000]){ const root=import.meta.dirname+"/p"+n; const A=[[],[]],B=[[],[]]; let seen,st; for(let i=0;i<3;i++){ const W=n=>n.find(x=>x.endsWith("userService0.ts")).toLowerCase();
 let [t,m,r]=await timed(async()=>{const p=await inSlices(projectFiles(root)); seen=p.files.length; const real=new Map(p.files.map(x=>[x.toLowerCase(),x])); return inSlices(integrationSteps({files:p.files,read:x=>p.read(real.get(x)??x),written:new Map([[W(p.files),"t1"]]),complete:p.complete,late:p.late,left:p.left}))}); st=r; A[0].push(t);A[1].push(m);
 let h=0;[t,m,r]=await timed(async()=>{const p=await inSlices(projectFiles(root)); const r=await inSlices(unusedSteps({files:p.files,read:p.read,created:new Set([W(p.files)]),late:p.late})); h=process.memoryUsage().heapUsed; return r}); B[0].push(t);B[1].push(m); if(r.unread) console.log("unread",r.unread); }
 console.log(n,"files seen",seen,"integration total",med(A[0]).toFixed(0),"longest block",med(A[1]).toFixed(0),"ms; unused total",med(B[0]).toFixed(0),"longest block",med(B[1]).toFixed(0),"ms",st.state,st.checked); }
```
