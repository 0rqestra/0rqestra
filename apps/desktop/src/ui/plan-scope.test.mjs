import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoStep } from './calm-run.mjs';
import { parsePlan } from './live-chat.mjs';
import { builtBefore, planRequest, planScope, requestWords } from './plan-scope.mjs';

// The racing game whose plan added a WebSocket server, identities and lobbies nobody asked for: such a plan no longer
// starts by itself. The Manager is asked once to plan without them; after that the card names them and waits.
const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const RACING = 'Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera racingbanor, datorstyrda motståndare och en professionell huvudmeny.';
const plan = { goal: 'Racing game', tasks: [
  { id: 't1', title: 'Car physics', role: 'Developer', goal: 'Grip, weight transfer and suspension.', deliverables: ['game/physics.js'] },
  { id: 't2', title: 'Main menu', role: 'Developer', goal: 'Track selection and settings; best laps in localStorage.', deliverables: ['game/menu.js'] },
  { id: 't3', title: 'Realtime server', role: 'Developer', goal: 'A WebSocket server with lobbies.', deliverables: ['server/index.js'] },
] };
const chat = (...rest) => [{ id: 'u1', kind: 'user', text: RACING }, ...rest, { id: 'a1', kind: 'assistant', text: '…' }];

describe('the scope check in the chat', () => {
  it('finds the lobby server in the racing plan and asks the Manager once to plan without it', () => {
    const scope = planScope(chat(), 'a1', plan);
    expect(scope.findings.map((f) => `${f.taskId}:${f.category}`)).toEqual(['t3:multiplayer', 't3:server']);
    expect(scope.groups.map((g) => g.label)).toEqual(['Multiplayer or online play', 'A backend server or API']);
    expect(scope.replan).toBe(true);
    expect(scope.text).toContain('t3 “Realtime server”');
  });

  it('asks only once: a plan that answers the app\'s own request waits for the person', () => {
    const again = planScope(chat({ id: 'a0', kind: 'assistant', text: '…' }, { id: 'u2', kind: 'user', auto: 'scope', text: 'The plan adds things I did not ask for: Multiplayer or online play' }), 'a1', plan);
    expect(again.findings.length).toBe(2);
    expect(again.replan).toBe(false);
  });

  it('reads only the person\'s own words: the app\'s automatic messages never allow a feature', () => {
    const messages = chat({ id: 'u2', kind: 'user', auto: 'scope', text: 'Multiplayer or online play, a server' });
    expect(requestWords(messages, 'a1')).toBe(RACING);
    const asked = [{ id: 'u1', kind: 'user', text: `${RACING} Jag vill kunna spela online mot mina vänner.` }, { id: 'a1', kind: 'assistant', text: '…' }];
    expect(planScope(asked, 'a1', plan).findings).toEqual([]);
    // Messages after the plan are not what led to it.
    expect(requestWords([...chat(), { id: 'u9', kind: 'user', text: 'add multiplayer' }], 'a1')).toBe(RACING);
  });

  it('does not count what an earlier run in the chat already built', () => {
    const earlier = { id: 'r1', kind: 'team', run: { tasks: [{ title: 'Lobby server', deliverables: ['server/index.js'], files: [{ path: 'server/lobby.js' }] }] } };
    expect(builtBefore([earlier, ...chat()], 'a1')).toBe('Lobby server\nserver/index.js\nserver/lobby.js');
    expect(planScope([earlier, ...chat()], 'a1', plan).findings).toEqual([]);
  });

  it('has nothing to say about a plan without tasks or a plan that only builds what was asked', () => {
    expect(planScope(chat(), 'a1', null)).toEqual({ findings: [], groups: [], text: '', replan: false });
    expect(planScope(chat(), 'a1', { ...plan, tasks: plan.tasks.slice(0, 2) }).findings).toEqual([]);
  });

  it('keeps the plan\'s brief for the main process, which checks it', () => {
    const brief = { vision: 'A fast, good-looking racer.', quality: ['60 fps'], notAsked: ['Online multiplayer'] };
    const text = `Here is the plan.\n<orqestra-plan>${JSON.stringify({ goal: 'Racer', brief, tasks: [{ id: 't1', title: 'Build', role: 'Developer', goal: 'Build it.' }] })}</orqestra-plan>`;
    expect(parsePlan(text).plan.brief).toEqual(brief);
    expect(parsePlan(text.replace(JSON.stringify(brief), '"just text"')).plan.brief).toBeUndefined();
  });

  it('shows the app\'s request as one quiet line', () => {
    expect(autoStep({ kind: 'user', auto: 'scope', text: 'The plan adds things I did not ask for' })).toEqual({ icon: 'retry', text: 'Asked the Manager to plan without what you did not ask for' });
  });
});

describe('the wiring', () => {
  it('holds such a plan before it would start by itself, in a shared project too', () => {
    const app = read('./App.jsx');
    const effect = app.slice(app.indexOf('const autoStarted=useRef(new Set());'), app.indexOf('function planControls('));
    const hold = effect.indexOf('if(scope.findings.length){autoStarted.current.add(m.id);if(scope.replan)planWithoutExtras(m,scope,{quiet:true});return;}');
    expect(hold).toBeGreaterThan(0);
    expect(hold).toBeLessThan(effect.indexOf('if(!linkedTeam)'));
    expect(hold).toBeLessThan(effect.indexOf('startPlan('));
    // The request is an automatic message, so its words never count as the person's in the next check.
    expect(app).toContain("sendLive(scope.text,project.messages,[],{team:true,auto:'scope',codexOnly:codexOnlyOf(msg)});");
  });

  it('names the tasks on both plan cards (the Manager\'s and the Planner\'s) and offers to plan without them', () => {
    const app = read('./App.jsx');
    expect(app).toContain('scope:scope.groups,onScopeReplan:scope.groups.length?()=>planWithoutExtras(msg,scope):null,');
    expect(app.match(/<PlanCard \{\.\.\.planControls\(/g)?.length).toBe(2);
    const card = read('./TeamRun.jsx');
    expect(card).toContain('{!startedRunId && scope?.length > 0 && <NotAsked groups={scope} onReplan={onScopeReplan}/>}');
    expect(card).toContain("coord === 'warn' || scope?.length > 0 ? 'Start anyway'");
    expect(card).toContain('Plan without it');
  });
});

// G9: the person's own words go with the plan to every agent and reviewer (main/team/plan.ts Plan.request).
describe('the request that goes with a plan', () => {
  const chat = [
    { id: 'u0', kind: 'user', text: 'Build a login page' },
    { id: 'r0', kind: 'team', run: { tasks: [] } },
    { id: 'u1', kind: 'user', text: 'Now make a really beautiful racing game' },
    { id: 'a1', kind: 'assistant', text: 'Which cars?' },
    { id: 'u2', kind: 'user', text: 'Sports cars, go ahead' },
    { id: 'u3', kind: 'user', auto: 'scope', text: 'Plan again without extras' },
    { id: 'p1', kind: 'assistant', text: 'Plan' },
  ];
  it('is what the person wrote since the last run, without the app\'s own messages', () => {
    expect(planRequest(chat, 'p1')).toBe('Now make a really beautiful racing game\n\nSports cars, go ahead');
  });
  it('falls back to their last message, and keeps the newest part when it is long', () => {
    expect(planRequest([...chat.slice(0, 2), { id: 'p2', kind: 'assistant' }], 'p2')).toBe('Build a login page');
    expect(planRequest([{ id: 'u', kind: 'user', text: `${'a'.repeat(50)}end` }, { id: 'p', kind: 'assistant' }], 'p', 10)).toBe('aaaaaaaend');
    expect(planRequest([], 'p')).toBe('');
  });
  it('is sent when a plan is asked for and when it starts', () => {
    const app = read('./App.jsx');
    expect(app).toContain('modelsOff:modelsOffFor(projectId),request:planRequest(project.messages,assistantId),');
    expect(app).toContain('modelsOff:modelsOffFor(projectId),request:planRequest(messagesOf(proj,chatOfMessage(proj,messageId)),messageId),team:');
  });
});
