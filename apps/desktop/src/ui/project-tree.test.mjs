import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CUSTOMER_FAMILIES, docGlance, familiesFor, familyFor, FAMILIES, BOX, LIGHT_MS, MESSAGE_MAX, WORLD, sameData, sameForTree, actionsFor, addressed, chatAddress, clamp, taskTitle, familyOf, familyPositions, lightsPending, modelList, peopleFor, projectTree, thumbSource, spread, treeLayout, treeLights, relayout, between, WRAP, heldThinking, THINK_HOLD_MS, LIVE_ASK_TITLE, LIVE_PLAN_TITLE, NARROW_TREE, narrowFamilies, pinchCamera } from './project-tree.mjs';

const tools = [{ provider: 'conn_orqestraai', name: 'Orqestra AI', models: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-5-5' }, { id: 'gpt-6.2-sol' }] }];
const catalog = [
  { id: 'google', methods: [{ supported: true, kind: 'api' }] },
  { id: 'cohere', methods: [{ supported: false, kind: 'api' }] },
];

const runMessage = (status, outputs, tasks, extra = {}) => ({ id: 'm-run', kind: 'team', run: { status, outputs, tasks, ...extra } });
const out = (taskId, kind, model, over = {}) => ({ taskId, agentId: `${kind}-${taskId}`, kind, attempt: 1, tool: 'conn_orqestraai', model, done: false, startedAt: 10, at: 10, ...over });

describe('the families', () => {
  it('shows only the families the person has switched on, in the usual order, and every family when none is', () => {
    const tree = projectTree({ tools, catalog });
    expect(tree.families.map((f) => f.id)).toEqual(['claude', 'openai']);
    expect(tree.families.every((f) => f.connected)).toBe(true);
    // A family that is not switched on shows only while it works.
    const working = projectTree({ tools, catalog, messages: [runMessage('running', [out('a', 'work', 'deepseek-v4-pro')], [{ id: 'a', title: 'A', status: 'working' }])] });
    expect(working.families.map((f) => f.id)).toEqual(['claude', 'openai', 'deepseek']);
    // Nothing switched on: all twelve, dimmed, so the tree says what can be connected.
    const none = projectTree({ tools: [], catalog });
    expect(none.families.map((f) => f.id)).toEqual(['claude', 'openai', 'gemini', 'deepseek', 'kimi', 'mistral', 'grok', 'qwen', 'llama', 'copilot', 'perplexity', 'cohere']);
    expect(none.families.find((f) => f.id === 'deepseek').line).toBe('Not connected');
    // Only what the catalogue really supports is marked as possible to connect.
    expect(none.families.find((f) => f.id === 'gemini').available).toBe(true);
    expect(none.families.find((f) => f.id === 'cohere').available).toBe(false);
  });

  it('shows the customer app its nine families, the core five on top and four below with GLM last', () => {
    const nine = CUSTOMER_FAMILIES.filter((f) => !f.optional);
    expect(nine.map((f) => f.name)).toEqual(['Claude', 'OpenAI', 'Gemini', 'DeepSeek', 'Kimi', 'Mistral', 'Grok', 'Llama', 'GLM']);
    expect(familiesFor(false)).toBe(FAMILIES);
    // Always all nine, dimmed until connected, so the rows keep their shape; Qwen only while it is connected.
    const tree = projectTree({ tools, catalog, customer: true });
    expect(tree.families.map((f) => f.id)).toEqual(nine.map((f) => f.id));
    expect(tree.families.filter((f) => f.connected).map((f) => f.id)).toEqual(['claude', 'openai']);
    expect(tree.families.find((f) => f.id === 'grok').line).toBe('Not connected');
    // The box's details then say how a customer adds it (ProjectTree.jsx): with an API key of their own.
    expect([tree.customer, projectTree({ tools, catalog }).customer]).toEqual([true, false]);
    const layout = treeLayout(tree);
    const rows = [nine.slice(0, 5), nine.slice(5)].map((row) => row.map((f) => layout.pos[`fam:${f.id}`]));
    expect(rows.map((row) => new Set(row.map((p) => p.y)).size)).toEqual([1, 1]);
    expect(rows[0][0].y).toBeLessThan(rows[1][0].y);
    // The two rows together are centred, the lower one half a column along so its lines run between the boxes above.
    expect(rows.flat().reduce((sum, p) => sum + p.x, 0) / 9).toBeCloseTo(720);
    expect(rows[1][0].x - rows[0][0].x).toBeCloseTo(WORLD.COL / 2);
    // Orqestra Dev keeps its twelve.
    expect(projectTree({ tools: [], catalog }).families).toHaveLength(12);
  });

  it('names the open models Orqestra AI runs by what they are, and adds a box at the end of the lower row only while one is on', () => {
    expect(familyFor('cloudflare-glm-4.7-flash', 'conn_orqestraai', true)).toBe('glm');
    expect(familyFor('openrouter-free', 'conn_orqestraai', true)).toBe('openrouter');
    expect(familyFor('cloudflare-llama-3.3-70b', 'conn_orqestraai', true)).toBe('llama');
    expect(familyFor('groq-gpt-oss-120b', 'conn_orqestraai', true)).toBe('openai');
    expect(familyFor('qwen3-max', 'conn_qwen', true)).toBe('qwen');
    expect(familyFor('command-r-plus', 'conn_cohere', true)).toBe('cohere');
    // Orqestra AI itself, with no model named, is no family; Dev's mapping is unchanged.
    expect(familyFor(null, 'conn_orqestraai', true)).toBe(null);
    expect(familyFor('openrouter-free', 'conn_orqestraai')).toBe('open');
    const free = [{ provider: 'conn_orqestraai', models: ['claude-sonnet-5-5', 'cloudflare-glm-4.7-flash', 'openrouter-free'].map((id) => ({ id })) }];
    const tree = projectTree({ tools: free, customer: true });
    expect(tree.families.map((f) => f.name).slice(-3)).toEqual(['Llama', 'GLM', 'OpenRouter']);
    expect(tree.families.find((f) => f.id === 'glm')).toMatchObject({ connected: true, vendor: 'zai', models: ['GLM 4.7 Flash (Cloudflare)'] });
    // Top row: the core five alone; the lower row holds the rest.
    const layout = treeLayout(tree);
    const ys = tree.families.map((f) => layout.pos[`fam:${f.id}`].y);
    expect(new Set(ys.slice(0, 5)).size).toBe(1);
    expect(new Set(ys.slice(5)).size).toBe(1);
    expect(ys[5]).toBeGreaterThan(ys[0]);
    // Without OpenRouter switched on it has no box, and Qwen has one only while a person's own Qwen is connected.
    expect(projectTree({ tools, customer: true }).families.some((f) => f.id === 'openrouter' || f.id === 'qwen')).toBe(false);
    const own = projectTree({ tools: [...free, { provider: 'conn_qwen', models: [{ id: 'qwen3-max' }] }], customer: true });
    expect(own.families.map((f) => f.name).slice(-2)).toEqual(['OpenRouter', 'Qwen']);
  });

  it('centres the families that are shown, up to six a row', () => {
    const four = [{ provider: 'conn_orqestraai', models: ['claude-sonnet-5-5', 'gpt-6.2-sol', 'deepseek-v4-pro', 'kimi-k3'].map((id) => ({ id })) }];
    const layout = treeLayout(projectTree({ tools: four }));
    const xs = ['claude', 'openai', 'deepseek', 'kimi'].map((f) => layout.pos[`fam:${f}`].x);
    expect((xs[0] + xs[3]) / 2).toBeCloseTo(720);
    expect(new Set(['claude', 'openai', 'deepseek', 'kimi'].map((f) => layout.pos[`fam:${f}`].y)).size).toBe(1);
  });

  it('knows the family of models and tools from every company', () => {
    expect(familyOf('claude-sonnet-5-5')).toBe('claude');
    expect(familyOf('kimi-k3')).toBe('kimi');
    expect(familyOf('sonar-pro')).toBe('perplexity');
    expect(familyOf('command-a')).toBe('cohere');
    expect(familyOf(null, 'copilot')).toBe('copilot');
    expect(familyOf('llama-5-70b')).toBe('llama');
    expect(familyOf('something-unknown', 'custom')).toBe(null);
  });

  it('places the second row half a column to the side, in the gaps of the first', () => {
    const at = familyPositions();
    expect(at.claude.y).toBe(WORLD.ROW1);
    expect(at.grok.y).toBe(WORLD.ROW2);
    expect(at.grok.x - at.claude.x).toBe(WORLD.COL / 2);
    for (const f of FAMILIES.slice(0, 6)) {
      // No box in the second row sits under a first-row family, so the branch drops through a gap.
      for (const g of FAMILIES.slice(6).filter((x) => !x.optional)) expect(Math.abs(at[f.id].x - at[g.id].x)).toBeGreaterThanOrEqual(BOX.fam.w / 2);
    }
  });
});

describe('work boxes come only from real work', () => {
  it('shows nothing below the families when nothing works and nothing was done', () => {
    const tree = projectTree({ tools });
    expect(tree.work).toEqual([]);
    expect(tree.orq.line).toBe('Ready');
  });

  it('says that no AI is connected instead of Ready when there is none to give work to', () => {
    expect(projectTree({ tools: [] }).orq.line).toBe('No AI connected');
  });

  it('is Ready with an AI added by API key, which lights its family, and with a custom model of no family', () => {
    const deepseek = projectTree({ tools: [{ provider: 'conn_deepseek1', name: 'DeepSeek API key', models: [{ id: 'deepseek-chat' }] }] });
    expect(deepseek.orq.line).toBe('Ready');
    expect(deepseek.families.find((f) => f.id === 'deepseek')).toMatchObject({ connected: true, line: 'Connected' });
    const custom = projectTree({ tools: [{ provider: 'conn_local1', name: 'My server', models: [{ id: 'house-model-7b' }] }] });
    expect(custom.families.some((f) => f.connected)).toBe(false);
    expect(custom.orq.line).toBe('Ready');
  });

  it('gets every ready AI from the app, also those added by API key that the team leaves alone until picked', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(app).toContain('const treeTools=readyProviders(forTeam(chatProviders,aiSettings));');
    expect(app).toContain("customer={Boolean(flavor.commercial)} tools={treeTools} messages={project.messages}");
    expect(app).toContain('<Orchestra key={`orch:${project.id}`} tools={treeTools} ');
  });

  it('shows one box per working model, two Claude models as two boxes, and a review in gold', () => {
    const tasks = [{ id: 't1', title: 'The report', status: 'working' }, { id: 't2', title: 'The summary', status: 'working' }, { id: 't3', title: 'The chart', status: 'reviewing' }];
    const outputs = [out('t1', 'work', 'claude-sonnet-5-5'), out('t2', 'work', 'claude-haiku-5-5'), out('t3', 'work', 'gpt-6.2-sol', { done: true }), out('t3', 'review', 'gemini-3.8-flash')];
    const tree = projectTree({ tools, messages: [runMessage('running', outputs, tasks)] });
    const active = tree.work.filter((w) => w.state !== 'past');
    expect(active.map((w) => [w.family, w.name, w.state])).toEqual([['claude', 'Sonnet 5.5', 'work'], ['claude', 'Haiku 5.5', 'work'], ['gemini', 'Flash 3.8', 'review']]);
    expect(tree.families.find((f) => f.id === 'claude').line).toBe('2 working');
    // A model working for a family that is not set up still shows the family as in use.
    expect(tree.families.find((f) => f.id === 'gemini').connected).toBe(true);
    expect(tree.orq.line).toBe('3 models working');
  });

  it('folds finished work into the family history list, never back into the tree', () => {
    const tasks = [{ id: 't1', title: 'The report', status: 'done' }];
    const messages = [runMessage('done', [out('t1', 'work', 'claude-sonnet-5-5', { done: true })], tasks), { id: 'a1', kind: 'assistant', status: 'done', startedAt: 5, calls: [{ provider: 'conn_orqestraai', model: 'claude-haiku-5-5' }] }];
    const closed = projectTree({ tools, messages });
    expect(closed.work).toEqual([]);
    const claude = closed.families.find((f) => f.id === 'claude');
    expect(claude.earlier).toBe(2);
    expect(claude.history.map((h) => h.line)).toEqual(['Worked on The report', 'Answered in the chat']);
  });

  it('lets Orqestra itself think while it answers: no model box and no model named, whichever model it uses', () => {
    const messages = [{ id: 'a1', kind: 'assistant', status: 'streaming', text: 'Hej', startedAt: 1, working: { provider: 'conn_orqestraai', model: 'claude-sonnet-5-5', activity: 'answering' } }];
    const lead = { provider: 'conn_orqestraai', model: 'claude-sonnet-5-5' };
    const tree = projectTree({ tools, messages, lead });
    expect(tree.work).toEqual([]);
    expect(tree.orq).toMatchObject({ busy: true, thinking: true, mine: true, line: 'Thinking' });
    expect(tree.families.find((f) => f.id === 'claude')).toMatchObject({ working: 0, line: 'Lead · Sonnet 5.5' });
    // Each step of the reply says what Orqestra does, with or without text yet.
    const doing = (activity, text = '') => projectTree({ tools, messages: [{ ...messages[0], text, working: { ...messages[0].working, activity } }] }).orq.line;
    expect(['assessing', 'searching', 'answering', 'details', 'planning'].map((a) => doing(a))).toEqual(['Thinking', 'Searching the web', 'Thinking', 'Checking the details', 'Planning the work']);
    expect(doing('planning', 'Jag bygger')).toBe('Planning the work');
    // The work it hands out shows as usual, and the Lead mark goes to the Lead's model there.
    const run = runMessage('running', [out('a', 'work', 'claude-sonnet-5-5')], [{ id: 'a', title: 'Build the page', status: 'working' }]);
    const after = projectTree({ tools, messages: [{ ...messages[0], status: 'done' }, run], lead });
    expect(after.work).toEqual([expect.objectContaining({ family: 'claude', lead: true, line: 'Build the page' })]);
    expect(after.orq).toMatchObject({ thinking: false, line: 'Sonnet 5.5 working' });
  });

  it('shows no work box while Orqestra only judges the task', () => {
    const messages = [{ id: 'a1', kind: 'assistant', status: 'streaming', text: '', working: { activity: 'assessing' } }];
    const tree = projectTree({ tools, messages });
    expect(tree.work).toEqual([]);
    expect(tree.orq).toMatchObject({ thinking: true, line: 'Thinking' });
  });

  it('keeps planning while a new plan is checked against the team, then hands out the work before a model has it', () => {
    const plan = { id: 'a1', kind: 'assistant', status: 'done', text: 'Plan', coordination: { checking: true } };
    expect(projectTree({ tools, messages: [plan] }).orq).toMatchObject({ thinking: true, busy: true, mine: true, line: 'Planning the work' });
    // A check after the plan started (or its answer) is not planning.
    expect(projectTree({ tools, messages: [{ ...plan, planStarted: 'r1' }] }).orq).toMatchObject({ thinking: false, line: 'Ready' });
    expect(projectTree({ tools, messages: [{ ...plan, coordination: { checking: false, result: { kind: 'clear' } } }] }).orq.line).toBe('Ready');
    // The run has started and no model has a task yet.
    const tasks = [{ id: 'a', title: 'Build', status: 'waiting' }, { id: 'b', title: 'Test', status: 'queued' }];
    const started = projectTree({ tools, messages: [{ ...plan, planStarted: 'r1', coordination: null }, runMessage('running', [], tasks)] });
    expect(started.orq).toMatchObject({ thinking: false, busy: true, mine: true, line: 'Handing out the work' });
    // A task that cannot start (blocked) is not handing out: Orqestra conducts the team as before.
    const blocked = projectTree({ tools, messages: [runMessage('running', [], [{ ...tasks[0], status: 'blocked' }])] });
    expect(blocked.orq.line).toBe('Conducting the team');
  });

  it('puts what it thinks about for you before the models that work', () => {
    const run = runMessage('running', [out('a', 'work', 'claude-sonnet-5-5'), out('b', 'work', 'gpt-6.2-sol')], [{ id: 'a', title: 'A', status: 'working' }, { id: 'b', title: 'B', status: 'working' }]);
    expect(projectTree({ tools, messages: [run] }).orq.line).toBe('2 models working');
    const asked = { id: 'a2', kind: 'assistant', status: 'streaming', text: '', working: { activity: 'planning' } };
    expect(projectTree({ tools, messages: [run, asked] }).orq).toMatchObject({ thinking: true, line: 'Planning the work' });
  });

  it('holds the thinking a moment after it ends, so the plan goes straight on to the run without a flash of Ready', () => {
    const thinking = { busy: true, thinking: true, mine: true, line: 'Planning the work' };
    const ready = { busy: false, thinking: false, mine: false, line: 'Ready' };
    const handing = { busy: true, thinking: false, mine: true, line: 'Handing out the work' };
    let step = heldThinking(thinking, null, 1000);
    expect(step).toEqual({ orq: thinking, held: { orq: thinking, until: 0 } });
    // The reply is done and the run has not started yet: the box still plans, for at most THINK_HOLD_MS.
    step = heldThinking(ready, step.held, 2000);
    expect(step.orq).toBe(thinking);
    expect(step.held.until).toBe(2000 + THINK_HOLD_MS);
    expect(heldThinking(ready, step.held, 2000 + THINK_HOLD_MS - 1).orq).toBe(thinking);
    // The run starts: it takes over at once.
    expect(heldThinking(handing, step.held, 2100)).toEqual({ orq: handing, held: null });
    // Nothing started: Ready once the moment is over, and never a hold without thinking before it.
    expect(heldThinking(ready, step.held, 2000 + THINK_HOLD_MS)).toEqual({ orq: ready, held: null });
    expect(heldThinking(ready, null, 2000)).toEqual({ orq: ready, held: null });
    expect(THINK_HOLD_MS).toBeLessThanOrEqual(1000);
  });

  it('draws the held thinking, and places the boxes from the tree as built', () => {
    const src = readFileSync(new URL('./ProjectTree.jsx', import.meta.url), 'utf8');
    expect(src).toContain('const tree = useHeldThinking(built);');
    expect(src).toContain('const target = useMemo(() => treeLayout(built, { compact, narrow }), [built, compact, narrow]);');
    expect(src).toContain('const { orq, held: next } = heldThinking(tree.orq, held.current);');
  });

  it('hangs a sub-agent from the agent that started it, across families', () => {
    const agents = [
      { id: 'a1', name: 'Lead', model: 'claude-sonnet-5-5', status: 'working', lead: true },
      { id: 'a2', name: 'Researcher', model: 'gpt-6.2-sol', status: 'working', parentId: 'a1' },
      { id: 'a3', name: 'Checker', model: 'claude-haiku-5-5', status: 'working', parentId: 'a2' },
    ];
    const tree = projectTree({ tools, messages: [{ id: 'r', kind: 'assistant', status: 'streaming', agents }] });
    const [lead, researcher, checker] = tree.work;
    expect(lead.parent).toBe(null);
    expect(researcher).toMatchObject({ family: 'openai', parent: lead.id });
    expect(checker).toMatchObject({ family: 'claude', parent: researcher.id });
    const layout = treeLayout(tree);
    expect(layout.pos[researcher.id].y).toBe(layout.pos[lead.id].y + WORLD.STEP);
    expect(layout.pos[checker.id].y).toBe(layout.pos[lead.id].y + 2 * WORLD.STEP);
    expect(layout.edges.find((e) => e.to === checker.id).from).toBe(researcher.id);
  });

  it('shows a teammate’s agent under its family when Live Sync names the model, and otherwise on the person', () => {
    const people = peopleFor({ linked: { team: { members: [{ userId: 'u1', name: 'philip', isYou: true }, { userId: 'u2', name: 'edwin' }] } }, status: () => 'online' });
    const partners = [
      { userId: 'u2', agentId: 'x', agentName: 'Writer', status: 'working', title: 'The table', model: 'gpt-6.2-sol' },
      { userId: 'u2', agentId: 'y', agentName: 'Old', status: 'done', title: 'Earlier' },
    ];
    const tree = projectTree({ tools, people, partners });
    expect(tree.work.map((w) => [w.family, w.source, w.line])).toEqual([['openai', 'partner', 'The table']]);
    expect(tree.people.map((p) => [p.name, p.line])).toEqual([['philip', 'Online'], ['edwin', 'Working · The table']]);
    const noModel = projectTree({ tools, people, partners: [{ userId: 'u2', agentId: 'x', agentName: 'Writer', status: 'working', title: 'The table' }] });
    expect(noModel.work).toEqual([]);
    expect(noModel.people[1].line).toBe('Working · The table');
  });
});

describe('products', () => {
  const tasks = [{ id: 't1', title: 'Write', status: 'reviewing', deliverables: ['rapport/rapport.md'] }, { id: 't2', title: 'Chart', status: 'done', deliverables: ['rapport/chart.svg'] }];
  const outputs = [out('t1', 'work', 'claude-sonnet-5-5', { done: true, at: 5 }), out('t2', 'work', 'gpt-6.2-sol', { done: true, at: 7 }), out('t1', 'review', 'gemini-3.8-flash')];
  const products = [{ id: 'p1', name: 'KU2 report', kind: 'document', folder: 'rapport', files: ['rapport/rapport.md'], plannedIds: [], building: true, progress: { done: 2, review: 1, working: 1, total: 5, finished: false } }];

  it('records who made, built on and reviewed a product', () => {
    const tree = projectTree({ tools, products, messages: [runMessage('running', outputs, tasks)] });
    const [p] = tree.products;
    expect(p.facts).toMatchObject({ madeBy: ['Sonnet 5.5'], builtBy: ['GPT-6.2 Sol'], reviewedBy: ['Flash 3.8'] });
    expect(p.line).toBe('2 of 5 tasks done');
    expect(p.state).toBe('2 of 5 tasks done · 1 in review');
    const kinds = treeLayout(tree).edges.filter((e) => e.to === p.id).map((e) => e.kind).sort();
    expect(kinds).toEqual(['quiet', 'rev']);
  });

  it('shows how many percent of a product being built are done, and nothing when it is not built or not counted', () => {
    const tree = projectTree({ tools, products, messages: [runMessage('running', outputs, tasks)] });
    expect(tree.products[0]).toMatchObject({ percent: 40, line: '2 of 5 tasks done', state: '2 of 5 tasks done · 1 in review' });
    const ready = projectTree({ tools, products: [{ ...products[0], building: false }] });
    expect(ready.products[0].percent).toBeNull();
    const uncounted = projectTree({ tools, products: [{ ...products[0], progress: null }] });
    expect(uncounted.products[0]).toMatchObject({ percent: null, line: 'Building' });
    // Drawn as a number in the corner of its picture and a bar along the bottom, and in its details; still with less motion.
    const src = readFileSync(new URL('./ProjectTree.jsx', import.meta.url), 'utf8');
    expect(src).toContain('<span className="pt-pct">{percent}%</span><span className="pt-bar"><i style={{ width: `${percent}%` }}/></span>');
    expect(src).toContain('percent={d.percent ?? null}');
    expect(src).toContain("`${p.percent}% done · ${p.state}`");
    // The product card in the graph view says it too: "67% · 2 of 3 tasks done", with its bar from the same number.
    const preview = readFileSync(new URL('./Preview.jsx', import.meta.url), 'utf8');
    expect(preview).toContain("[progressPercent(product.progress) === null ? null : `${progressPercent(product.progress)}%`, progressText(product.progress)].filter(Boolean).join(' · ')");
    expect(preview).toContain('<i style={{ width: `${progressPercent(product.progress)}%` }} />');
    const css = readFileSync(new URL('./tree.css', import.meta.url), 'utf8');
    expect(css).toMatch(/:root\[data-work-motion=static\] \.pt-bar i\{transition:none\}/);
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion:reduce)'));
    expect(reduced.slice(0, reduced.indexOf('\n}'))).toContain('.pt-bar i{transition:none}');
  });

  it('hangs a product from its maker’s family by a quiet line once the maker folds away', () => {
    const tree = projectTree({ tools, products, messages: [runMessage('running', outputs, tasks)] });
    const edges = treeLayout(tree).edges.filter((e) => e.to === 'prod:p1');
    expect(edges.map((e) => [e.from, e.kind])).toEqual([['fam:claude', 'quiet'], ['gemini-review', 'rev']].map(([f, k]) => (f === 'gemini-review' ? [tree.work.find((w) => w.kind === 'review').id, k] : [f, k])));
  });
});

describe('the layout', () => {
  // The end points of a line's path ("M x y ..." to the last "x y").
  // A path that ends with "V y" ends at the x of the point before it.
  const ends = (d) => { const n = d.match(/-?\d+(\.\d+)?/g).map(Number); const v = /V\s*-?[\d.]+\s*$/.test(d); return { from: { x: n[0], y: n[1] }, to: { x: n[n.length - (v ? 3 : 2)], y: n[n.length - 1] } }; };
  const meets = (layout) => {
    for (const e of layout.edges) {
      const { from, to } = ends(e.d);
      const a = layout.pos[e.from], b = layout.pos[e.to];
      expect(from.x).toBeCloseTo(a.x, 0);
      expect(from.y).toBeCloseTo(a.y + BOX[layout.kinds[e.from]].h / 2, 0);
      expect(to.x).toBeCloseTo(b.x, 0);
      expect(to.y).toBeCloseTo(b.y - BOX[layout.kinds[e.to]].h / 2, 0);
    }
  };
  const many = (n) => {
    const tasks = Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `T${i}`, status: 'working' }));
    return projectTree({ tools, messages: [runMessage('running', tasks.map((t, i) => out(t.id, 'work', 'claude-sonnet-5-5', { startedAt: i + 1 })), tasks)] });
  };

  it('ends every line on the borders of its two boxes, also part-way through a move (the Row view while work runs)', () => {
    const before = treeLayout(many(2), { compact: true });
    const after = treeLayout(many(5), { compact: true });
    meets(after);
    for (const t of [0, 0.3, 0.7]) meets(relayout(after, between(before.pos, after.pos, t)));
  });

  it('moves boxes part-way, eased, and puts a new box at its place at once', () => {
    const from = { a: { x: 0, y: 0 } };
    const to = { a: { x: 100, y: 50 }, b: { x: 7, y: 8 } };
    const mid = between(from, to, 0.5);
    expect(mid.a.x).toBeGreaterThan(50);
    expect(mid.a.x).toBeLessThan(100);
    expect(mid.b).toEqual(to.b);
    expect(between(from, to, 1)).toBe(to);
  });

  it('routes a line to a box in a lower row beside the column, never through the box above it', () => {
    const layout = treeLayout(many(6), { compact: true });
    const lower = Object.keys(layout.pos).filter((id) => layout.kinds[id] === 'agent' && layout.via[id]);
    expect(lower.length).toBeGreaterThan(0);
    for (const id of lower) {
      const e = layout.edges.find((x) => x.to === id);
      const b = layout.pos[id];
      // The line runs down a gap beside the column: its vertical stretch is at least half a box width from the centre.
      const xs = [...e.d.matchAll(/C [^,]+, [^,]+, (-?[\d.]+) /g)].map((m) => Number(m[1]));
      expect(Math.abs(xs[0] - b.x)).toBeGreaterThan(BOX.agent.w / 2);
      // It turns in between the rows, above the box and below the box over it.
      const hook = b.y - BOX.agent.h / 2 - 16;
      const r1 = (n) => Math.round(n * 10) / 10;
      expect(e.d).toContain(`Q ${r1(b.x)} ${r1(hook)} ${r1(b.x)} ${r1(hook + 8)}`);
      expect(hook).toBeGreaterThan(b.y - WRAP + BOX.agent.h / 2);
    }
    meets(layout);
  });

  it('centres work under its family and pushes neighbours aside, never stacking', () => {
    const tasks = ['a', 'b', 'c'].map((id) => ({ id, title: id, status: 'working' }));
    const outputs = [out('a', 'work', 'claude-sonnet-5-5', { startedAt: 1 }), out('b', 'work', 'claude-haiku-5-5', { startedAt: 2 }), out('c', 'work', 'gpt-6.2-sol', { startedAt: 3 })];
    const layout = treeLayout(projectTree({ tools, messages: [runMessage('running', outputs, tasks)] }));
    const xs = Object.entries(layout.pos).filter(([id]) => layout.kinds[id] === 'agent').map(([, p]) => p.x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 1) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(BOX.agent.w);
  });

  it('keeps earlier boxes in place when a new one joins another family', () => {
    const tasks = ['a', 'b'].map((id) => ({ id, title: id, status: 'working' }));
    const one = treeLayout(projectTree({ tools, messages: [runMessage('running', [out('a', 'work', 'gpt-6.2-sol', { startedAt: 1 })], tasks)] }));
    const two = treeLayout(projectTree({ tools, messages: [runMessage('running', [out('a', 'work', 'gpt-6.2-sol', { startedAt: 1 }), out('b', 'work', 'claude-haiku-5-5', { startedAt: 2 })], tasks)] }));
    const id = Object.keys(one.pos).find((k) => one.kinds[k] === 'agent');
    expect(two.pos[id]).toEqual(one.pos[id]);
    // The fixed layer never moves.
    expect(two.pos['fam:claude']).toEqual(one.pos['fam:claude']);
    expect(two.pos.orq).toEqual(one.pos.orq);
  });

  it('keeps a row inside the families’ span, and centres a row that is wider than it', () => {
    expect(clamp(spread([{ id: 'a', want: 60 }, { id: 'b', want: 60 }])).map((a) => a.x)).toEqual([110, 306]);
    const wide = clamp(spread(Array.from({ length: 12 }, (_, i) => ({ id: String(i), want: 720 }))));
    expect((wide[0].x + wide.at(-1).x) / 2).toBeCloseTo(720);
  });

  it('makes the families compact in a narrow panel, without moving anything else', () => {
    // Every family shown (nothing switched on yet): the widest tree.
    const wide = treeLayout(projectTree({ tools: [] }));
    const narrow = treeLayout(projectTree({ tools: [] }), { compact: true });
    expect(narrow.bounds.w).toBeLessThan(wide.bounds.w * 0.75);
    expect(narrow.pos.orq).toEqual(wide.pos.orq);
    expect(narrow.pos['fam:grok'].x - narrow.pos['fam:claude'].x).toBe(66);
    const two = treeLayout(projectTree({ tools }), { compact: true });
    expect(two.pos['fam:openai'].x - two.pos['fam:claude'].x).toBe(132);
  });

  it('draws rails to every family shown, dashed for families that are not connected', () => {
    const layout = treeLayout(projectTree({ tools }));
    const rails = layout.edges.filter((e) => e.from === 'orq');
    expect(rails.filter((e) => e.kind === 'rail').map((e) => e.to)).toEqual(['fam:claude', 'fam:openai']);
    expect(treeLayout(projectTree({ tools: [] })).edges.filter((e) => e.from === 'orq')).toHaveLength(12);
    expect(layout.bounds.w).toBeGreaterThan(0);
  });
});

describe('lights run only for real events', () => {
  const people = [{ id: 'u1', name: 'Philip', you: true, presence: 'online', line: 'Online' }];

  it('lets Orqestra itself think while it makes the plan, with no model named, then hands out the work as usual', () => {
    const graph = { nodes: [{ id: 'planner', agent: { tool: 'conn_orqestraai', model: 'gpt-6.2-astra' } }] };
    const planning = { id: 'p1', kind: 'assistant', status: 'done', planning: { status: 'running', plannerId: 'planner', tool: 'conn_orqestraai', model: 'gpt-6.2-astra', startedAt: 1000 } };
    const tree = projectTree({ tools, people, graph, messages: [planning] });
    expect(tree.orq).toMatchObject({ thinking: true, busy: true, line: 'Planning the work' });
    expect(tree.work).toEqual([]);
    expect(JSON.stringify(tree)).not.toMatch(/astra/i);
    // The request runs to Orqestra and stops there: no model lights up while it thinks.
    expect(treeLights(tree, treeLayout(tree), 1500).map((l) => l.id)).toEqual(['person:u1>orq']);
    // The plan is made: Orqestra stops thinking, the plan leaves no model box, and the run's work shows as usual.
    const run = runMessage('running', [out('a', 'work', 'claude-sonnet-5-5')], [{ id: 'a', title: 'Build the page', status: 'working' }]);
    const after = projectTree({ tools, people, graph, messages: [{ ...planning, planning: { ...planning.planning, status: 'done' } }, run] });
    expect(after.orq.thinking).toBe(false);
    expect(after.work.map((w) => w.family)).toEqual(['claude']);
    expect(treeLights(after, treeLayout(after), 1500).map((l) => l.id)).toContain('orq>fam:claude');
  });

  it('keeps the thinking still when the work animations do not move', () => {
    const css = readFileSync(new URL('./tree.css', import.meta.url), 'utf8');
    expect(css).toMatch(/:root\[data-work-motion=static\] \.pt-orq\.is-thinking \.pt-mark:after/);
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion:reduce)'));
    expect(reduced.slice(0, reduced.indexOf('\n}'))).toContain('.pt-orq.is-thinking .pt-mark:after');
  });

  it('runs no light when nothing happens', () => {
    const tree = projectTree({ tools, people });
    expect(treeLights(tree, treeLayout(tree), 1000)).toEqual([]);
    expect(lightsPending(tree, 1000)).toBe(false);
  });

  it('runs a steady flow from the person to Orqestra while it thinks, and on to each model once it hands out the work', () => {
    const messages = [{ id: 'a1', kind: 'assistant', status: 'streaming', text: '', startedAt: 1000, working: { provider: 'conn_orqestraai', model: 'claude-sonnet-5-5', activity: 'answering' } }];
    const tree = projectTree({ tools, people, messages });
    const layout = treeLayout(tree);
    const at = (t) => treeLights(tree, layout, t).map((l) => [l.id, l.tone, l.kind]);
    // The flow stops at Orqestra while it thinks: no model lights up.
    expect(at(1500)).toEqual([['person:u1>orq', 'g', 'stream']]);
    // Still thinking long after it started: the light does not stop.
    expect(at(1000 + 10 * LIGHT_MS)).toEqual([['person:u1>orq', 'g', 'stream']]);
    // Only the one-off light needs the clock; the steady flow is CSS.
    expect(lightsPending(tree, 1500)).toBe(true);
    expect(lightsPending(tree, 1000 + LIGHT_MS + 1)).toBe(false);
    // The work is handed out: the flow goes on to the family and the model, for as long as it works.
    const run = runMessage('running', [out('a', 'work', 'claude-sonnet-5-5')], [{ id: 'a', title: 'Build the page', status: 'working' }]);
    const handed = projectTree({ tools, people, messages: [{ ...messages[0], status: 'done' }, run] });
    const box = handed.work[0].id;
    expect(treeLights(handed, treeLayout(handed), 1e12).map((l) => [l.id, l.tone, l.kind])).toEqual([['person:u1>orq', 'g', 'stream'], ['orq>fam:claude', 'v', 'stream'], [`fam:claude>${box}`, 'v', 'stream']]);
    // Done: no light.
    const done = projectTree({ tools, people, messages: [{ ...messages[0], status: 'done', calls: [{ model: 'claude-sonnet-5-5', provider: 'conn_orqestraai' }] }] });
    expect(treeLights(done, treeLayout(done), 1500)).toEqual([]);
  });

  it('runs the flow from a teammate to Orqestra while their agents work (Live Sync)', () => {
    const two = [...people, { id: 'u2', name: 'Edwin', you: false, presence: 'online', line: 'Online' }];
    const partners = [{ userId: 'u2', agentId: 'a-builder', agentName: 'Code builder', status: 'working', title: 'Bygg spelmotorn', model: 'claude-haiku-4-5', provider: 'claude', sentAt: new Date(1000).toISOString() }];
    const tree = projectTree({ tools, people: two, partners });
    const ids = treeLights(tree, treeLayout(tree), 5000).map((l) => l.id);
    expect(ids).toEqual(['person:u2>orq', 'orq>fam:claude', 'fam:claude>partner:u2:a-builder']);
    // Edwin's box says what he does; yours has no light.
    expect(tree.people.find((p) => p.id === 'person:u2').line).toBe('Working · Bygg spelmotorn');
    expect(ids).not.toContain('person:u1>orq');
  });

  it('lets Orqestra think for a teammate too while they talk with it, with no model box (Live Sync)', () => {
    const two = [...people, { id: 'u2', name: 'Edwin', you: false, presence: 'online', line: 'Online' }];
    const manager = { userId: 'u2', agentId: 'manager', agentName: 'Orqestra', status: 'working', title: 'Working with Orqestra', model: 'claude-haiku-4-5', provider: 'claude', sentAt: new Date(1000).toISOString() };
    const tree = projectTree({ tools, people: two, partners: [manager] });
    expect(tree.work).toEqual([]);
    expect(tree.orq).toMatchObject({ thinking: true, busy: true, mine: false, thinkingFor: ['u2'], line: 'Thinking' });
    expect(JSON.stringify([tree.orq, tree.work, tree.people])).not.toMatch(/haiku/i);
    expect(tree.people.find((p) => p.id === 'person:u2').line).toBe('Working with Orqestra');
    // Their light runs to Orqestra and stops there; yours does not run.
    expect(treeLights(tree, treeLayout(tree), 5000).map((l) => l.id)).toEqual(['person:u2>orq']);
    // Writing their plan: Orqestra plans the work.
    const planning = projectTree({ tools, people: two, partners: [{ ...manager, title: LIVE_PLAN_TITLE }] });
    expect(planning.orq.line).toBe('Planning the work');
    expect(planning.people.find((p) => p.id === 'person:u2').line).toBe('Planning with Orqestra');
    // The title is the one Live Sync sends.
    expect(readFileSync(new URL('../main/teams/live-work.ts', import.meta.url), 'utf8')).toContain(`export const PLAN_TITLE = "${LIVE_PLAN_TITLE}";`);
  });

  it('waits for a teammate who was asked a question, with a light back to them, while they are here (Live Sync)', () => {
    const two = [...people, { id: 'u2', name: '@edwin', you: false, presence: 'online', line: 'Online' }];
    const asked = { userId: 'u2', agentId: 'manager', agentName: 'Orqestra', status: 'blocked', title: LIVE_ASK_TITLE, sentAt: new Date(1000).toISOString() };
    const tree = projectTree({ tools, people: two, partners: [asked] });
    expect(tree.orq).toMatchObject({ waiting: true, waitingFor: ['person:u2'], thinking: false, busy: false, line: 'Waiting for @edwin' });
    expect(tree.people.find((p) => p.id === 'person:u2')).toMatchObject({ asked: true, line: 'Answering Orqestra' });
    expect(tree.people.find((p) => p.id === 'person:u1').asked).toBeUndefined();
    expect(treeLights(tree, treeLayout(tree), 5000).map((l) => [l.id, l.tone, l.kind])).toEqual([['person:u2>orq', 'g', 'ask']]);
    // Gone from the project (offline): nothing waits on the tree.
    const gone = projectTree({ tools, people: [people[0], { ...two[1], presence: 'offline', line: 'Offline' }], partners: [asked] });
    expect(gone.orq).toMatchObject({ waiting: false, line: 'Ready' });
    expect(treeLights(gone, treeLayout(gone), 5000)).toEqual([]);
    // Another blocked reply is not a question.
    expect(projectTree({ tools, people: two, partners: [{ ...asked, title: 'Working with Orqestra' }] }).orq.waiting).toBe(false);
    // The title is the one Live Sync sends.
    expect(readFileSync(new URL('../main/teams/live-work.ts', import.meta.url), 'utf8')).toContain(`export const ASK_TITLE = "${LIVE_ASK_TITLE}";`);
  });

  it('waits for your answer to its question card, or to a specialist\'s question while the run works', () => {
    const q = '<orqestra-question>{"question":"Which style?","options":[{"label":"Dark"},{"label":"Light"}]}</orqestra-question>';
    const asked = [{ id: 'u', kind: 'user', text: 'Build a site' }, { id: 'a', kind: 'assistant', status: 'done', text: `Before I start:\n${q}` }];
    const tree = projectTree({ tools, people, messages: asked });
    expect(tree.orq).toMatchObject({ waiting: true, waitingFor: ['person:u1'], line: 'Waiting for your answer' });
    expect(tree.people[0]).toMatchObject({ asked: true, line: 'Orqestra asks you' });
    expect(treeLights(tree, treeLayout(tree), 5000).map((l) => [l.id, l.kind])).toEqual([['person:u1>orq', 'ask']]);
    // Answered, or the person wrote something else after it: Orqestra is ready (or thinks again).
    expect(projectTree({ tools, people, messages: [asked[0], { ...asked[1], answered: { kind: 'option', label: 'Dark' } }] }).orq).toMatchObject({ waiting: false, line: 'Ready' });
    expect(projectTree({ tools, people, messages: [...asked, { id: 'u2', kind: 'user', text: 'Dark' }] }).orq.waiting).toBe(false);
    // A reply without a question, or one still being written, waits for nobody.
    expect(projectTree({ tools, people, messages: [asked[0], { ...asked[1], text: 'Done.' }] }).orq.waiting).toBe(false);
    expect(projectTree({ tools, people, messages: [asked[0], { ...asked[1], status: 'streaming' }] }).orq.waiting).toBe(false);
    // A specialist's open question while its run works: your box is asked, and the light runs back to you.
    const card = { id: 'q-k', kind: 'agentQuestion', key: 'k', runId: 'r1', question: 'Which port?', options: [], askers: [], status: 'pending' };
    const run = { id: 'm-run', kind: 'team', run: { id: 'r1', status: 'running', outputs: [out('t1', 'work', 'claude-sonnet-5-5')], tasks: [{ id: 't1', title: 'Serve', status: 'working' }] } };
    const working = projectTree({ tools, people, messages: [run, card] });
    expect(working.people[0]).toMatchObject({ asked: true, line: 'Orqestra asks you' });
    expect(working.orq).toMatchObject({ waiting: true, busy: true });
    expect(treeLights(working, treeLayout(working), 5000).map((l) => [l.id, l.kind])[0]).toEqual(['person:u1>orq', 'ask']);
    // Answered, or the run is over: nobody waits.
    expect(projectTree({ tools, people, messages: [run, { ...card, answered: { text: '8080' } }] }).orq.waiting).toBe(false);
    expect(projectTree({ tools, people, messages: [{ ...run, run: { ...run.run, status: 'done' } }, card] }).orq.waiting).toBe(false);
  });

  it('runs a gold flow while a product is written and while it is reviewed', () => {
    const tasks = [{ id: 't1', title: 'Write', status: 'working', deliverables: ['r/a.md'] }, { id: 't2', title: 'Check', status: 'reviewing', deliverables: ['r/b.md'] }];
    const outputs = [out('t1', 'work', 'claude-sonnet-5-5', { startedAt: 1 }), out('t2', 'work', 'gpt-6.2-sol', { done: true, startedAt: 1 }), out('t2', 'review', 'gemini-3.8-flash', { startedAt: 1 })];
    const products = [{ id: 'p', name: 'R', kind: 'document', folder: 'r', files: [], plannedIds: [], building: true }];
    const tree = projectTree({ tools, people, messages: [runMessage('running', outputs, tasks)], products });
    const lights = treeLights(tree, treeLayout(tree), 1e12);
    const toProduct = lights.filter((l) => l.id.endsWith('>prod:p'));
    expect(toProduct.map((l) => l.tone)).toEqual(['g', 'g']);
    expect(lights.every((l) => l.kind === 'stream')).toBe(true);
  });
});

describe('scale', () => {
  for (const n of [3, 20, 50]) {
    it(`keeps ${n} working agents apart and within bounds`, () => {
      const models = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'gpt-6.2-sol', 'gemini-3.8-flash', 'deepseek-v4', 'kimi-k3', 'mistral-medium-latest'];
      const tasks = Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, status: 'working' }));
      const outputs = tasks.map((t, i) => out(t.id, 'work', models[i % models.length], { startedAt: i }));
      const tree = projectTree({ tools, messages: [runMessage('running', outputs, tasks)] });
      const layout = treeLayout(tree);
      const boxes = Object.entries(layout.pos).filter(([id]) => layout.kinds[id] === 'agent').map(([, p]) => p);
      expect(boxes).toHaveLength(n);
      // Rows of at most six, each inside the families' span, never overlapping; the tree grows deeper, not wider.
      const rows = [...new Set(boxes.map((b) => b.y))].sort((a, b) => a - b);
      expect(rows.length).toBeGreaterThanOrEqual(Math.ceil(n / 6));
      for (const y of rows) {
        const row = boxes.filter((b) => b.y === y).sort((a, b) => a.x - b.x);
        expect(row.length).toBeLessThanOrEqual(6);
        for (let i = 1; i < row.length; i += 1) expect(row[i].x - row[i - 1].x).toBeGreaterThanOrEqual(BOX.agent.w);
      }
      // Each family's work stays near it: no box is more than about two columns from its family.
      for (const w of tree.work) expect(Math.abs(layout.pos[w.id].x - layout.pos[`fam:${w.family}`].x)).toBeLessThanOrEqual(2.5 * 210);
      for (let i = 1; i < rows.length; i += 1) expect(rows[i] - rows[i - 1]).toBeGreaterThanOrEqual(BOX.agent.h + 20);
      const fams = familyPositions();
      expect(layout.bounds.w).toBeLessThan(fams.cohere.x - fams.claude.x + 400);
      for (const b of boxes) {
        expect(b.x - BOX.agent.w / 2).toBeGreaterThanOrEqual(layout.bounds.x);
        expect(b.x + BOX.agent.w / 2).toBeLessThanOrEqual(layout.bounds.x + layout.bounds.w);
      }
      expect(tree.orq.line).toBe(n === 1 ? 'Sonnet 5.5 working' : `${n} models working`);
    });
  }
});

describe('engine sub-agents in the tree (phase 3)', () => {
  it('hangs a sub-agent from the agent that started it, across families', () => {
    const agents = [
      { id: 'a1', parentId: null, depth: 0, name: 'Lead', kind: 'lead', lead: true, model: 'claude-sonnet-5-5', status: 'working', startedAt: 1, at: 1 },
      { id: 'a2', parentId: 'a1', depth: 1, name: 'Writer 1', kind: 'worker', model: 'gpt-6.1-sol', task: 'Draft', status: 'working', startedAt: 2, at: 2 },
      { id: 'a3', parentId: 'a2', depth: 2, name: 'Researcher 1.1', kind: 'worker', model: 'gemini-3.8-flash', task: 'Sources', status: 'working', startedAt: 3, at: 3 },
    ];
    const tree = projectTree({ messages: [{ id: 'm1', kind: 'assistant', status: 'streaming', text: '', agents: [...agents, { id: 'a4', parentId: 'a1', depth: 1, name: 'Reviewer 2', kind: 'reviewer', model: 'claude-opus-5-5', status: 'working', startedAt: 4, at: 4 }] }], now: 10 });
    const box = (id) => tree.work.find((w) => w.id === `agent:m1:${id}`);
    expect(box('a3')).toMatchObject({ family: 'gemini', parent: 'agent:m1:a2' });
    expect(box('a2')).toMatchObject({ family: 'openai', parent: 'agent:m1:a1', state: 'work' });
    expect(box('a4')).toMatchObject({ family: 'claude', state: 'review' });
    const layout = treeLayout(tree);
    expect(layout.edges.some((e) => e.from === 'agent:m1:a2' && e.to === 'agent:m1:a3')).toBe(true);
    expect(layout.pos['agent:m1:a3'].y).toBeGreaterThan(layout.pos['agent:m1:a2'].y);
  });
});

describe('working together from the tree (phase 4)', () => {
  const person = (over = {}) => ({ kind: 'person', data: { personId: 'u2', name: 'Edwin', you: false, ...over } });
  const agent = (over = {}) => ({ kind: 'agent', data: { id: 'w', name: 'Sonnet 5.5', agentName: 'Writer 1', source: 'engine', task: 'Draft', ...over } });

  it('offers a person a message and a task only in a shared project, and yourself only a task', () => {
    expect(actionsFor(person(), { shared: false })).toEqual([]);
    expect(actionsFor(person(), { shared: true }).map((a) => a.id)).toEqual(['message', 'task']);
    expect(actionsFor(person({ you: true, name: 'Philip' }), { shared: true }).map((a) => a.id)).toEqual(['task']);
  });

  it('lets a team agent take a direct request only when it can, and otherwise addresses it in the chat', () => {
    const run = agent({ source: 'run', agentId: 'n1' });
    expect(actionsFor(run, { canAsk: (id) => id === 'n1' }).map((a) => a.id)).toEqual(['ask']);
    expect(actionsFor(run, { canAsk: () => false }).map((a) => a.id)).toEqual(['chat']);
    expect(actionsFor(agent(), {}).map((a) => a.id)).toEqual(['chat']);
    // A teammate's agent runs on their computer: the message goes to the teammate, and only in a shared project.
    expect(actionsFor(agent({ source: 'partner', userId: 'u2' }), { shared: true, personName: () => 'Edwin' })[0]).toMatchObject({ id: 'message', label: 'Message Edwin about it' });
    expect(actionsFor(agent({ source: 'partner', userId: 'u2' }), { shared: false })).toEqual([]);
    expect(actionsFor({ kind: 'prod', data: {} }).map((a) => a.id)).toEqual(['open']);
    expect(actionsFor({ kind: 'orq', data: {} })).toEqual([]);
  });

  it('writes the addresses and refuses empty or overlong text', () => {
    expect(chatAddress({ name: 'Sonnet 5.5', agentName: 'Writer 1' })).toBe('To Writer 1 (Sonnet 5.5): ');
    expect(chatAddress({ name: 'Flash 3.8' })).toBe('To Flash 3.8: ');
    expect(addressed('Edwin', '  Can you check the table?  ')).toBe('@Edwin Can you check the table?');
    expect(addressed('Edwin', 'Looks good', 'Fix tests')).toBe('@Edwin (about “Fix tests”) Looks good');
    expect(addressed('Edwin', '   ')).toBeNull();
    expect(addressed('Edwin', 'x'.repeat(MESSAGE_MAX))).toBeNull();
    expect(taskTitle('  Write   the\nsummary ')).toBe('Write the summary');
    expect(taskTitle('x'.repeat(201))).toBeNull();
    expect(taskTitle('')).toBeNull();
  });

  it("keeps a product's history from the runs, newest first, with who did what", () => {
    const run = {
      id: 'r1', status: 'done',
      tasks: [{ id: 't1', title: 'Write report', status: 'done', files: [{ path: 'rapport.md' }] }],
      outputs: [
        { taskId: 't1', kind: 'work', agentId: 'n1', attempt: 1, model: 'gpt-6.1-sol', tool: 'codex', done: true, at: 100, startedAt: 90 },
        { taskId: 't1', kind: 'review', agentId: 'n2', attempt: 1, model: 'claude-sonnet-5-5', tool: 'claude', done: true, at: 200, startedAt: 150 },
      ],
    };
    const graph = { nodes: [{ id: 'n1', name: 'Writer' }, { id: 'n2', name: 'Reviewer' }] };
    const tree = projectTree({ messages: [{ id: 'm1', kind: 'team', run }], graph, products: [{ id: 'p1', name: 'Report', kind: 'document', entry: 'rapport.md', files: ['rapport.md'], updatedAt: 210 }], now: 300 });
    const h = tree.products[0].facts.history;
    expect(h.map((x) => x.what)).toEqual(['Reviewed it', 'Made it']);
    expect(h[1].who).toMatch(/Writer/);
    expect(tree.products[0].facts.changes).toBe(2);
  });
});

describe('GitHub in the tree', () => {
  const run = (id, github, status = 'done') => ({ id, kind: 'team', run: { id: `r-${id}`, status, startedAt: 1, endedAt: 2, tasks: [{ id: 't1', title: 'Booking API', status: 'done', deliverables: ['api.py'] }], outputs: [{ taskId: 't1', kind: 'work', agentId: 'a1', model: 'claude-sonnet-5-5', tool: 'claude', done: true, at: 2 }], ...(github ? { github } : {}) } });
  it('shows nothing until something really happened on GitHub', () => {
    expect(projectTree({ messages: [run('m1')] }).github).toEqual([]);
    expect(projectTree({ messages: [{ kind: 'githubRepo', status: 'ask', name: 'x' }] }).github).toEqual([]);
  });
  it('one box per repository, with its newest state and where it came from', () => {
    const tree = projectTree({ messages: [
      { id: 'c', kind: 'githubRepo', status: 'created', repo: 'philip-s/bokning', url: 'https://github.com/philip-s/bokning' },
      run('m1', { state: 'ask', repo: 'philip-s/bokning', branch: 'orqestra/r-m1/booking', detail: '' }),
    ] });
    expect(tree.github).toHaveLength(1);
    expect(tree.github[0]).toMatchObject({ id: 'gh:philip-s/bokning', state: 'ask', line: 'Waiting for your yes', branch: 'orqestra/r-m1/booking', runKey: 'm1' });
    expect(tree.github[0].history.map((h) => h.state)).toEqual(['ask', 'created']);
    const pr = projectTree({ messages: [run('m1', { state: 'pr', repo: 'philip-s/bokning', branch: 'b', url: 'https://github.com/philip-s/bokning/pull/7' })] });
    expect(actionsFor({ kind: 'gh', data: pr.github[0] })).toEqual([{ id: 'github', kind: 'button', label: 'Open the pull request', hint: '' }]);
  });
  it('places the box below the work and draws its line from the run', () => {
    const m = run('m1', { state: 'pr', repo: 'a/b', branch: 'b', url: 'https://github.com/a/b/pull/1' }, 'running');
    m.run.tasks[0].status = 'working';
    m.run.outputs[0].done = false;
    const tree = projectTree({ messages: [m] });
    const layout = treeLayout(tree);
    expect(layout.kinds['gh:a/b']).toBe('gh');
    expect(layout.edges.some((e) => e.to === 'gh:a/b')).toBe(true);
    const work = Object.entries(layout.kinds).filter(([, k]) => k === 'agent').map(([id]) => layout.pos[id].y);
    expect(layout.pos['gh:a/b'].y).toBeGreaterThan(Math.max(...work));
  });
});

describe('family rows', () => {
  const ids = (n) => FAMILIES.slice(0, n).map((f) => f.id);
  for (const n of [7, 8, 9, 10, 11, 12]) {
    it(`${n} families: rows as even as can be, and the second row in the first row's gaps`, () => {
      const p = Object.values(familyPositions(100, ids(n)));
      const top = p.filter((x) => x.row === 0).map((x) => x.x);
      const low = p.filter((x) => x.row === 1).map((x) => x.x);
      expect(Math.abs(top.length - low.length)).toBeLessThanOrEqual(1);
      expect(top.length).toBeGreaterThanOrEqual(low.length);
      for (const x of low) expect(Math.min(...top.map((t) => Math.abs(t - x)))).toBeGreaterThanOrEqual(25);
      // Each row is centred (up to the quarter-column stagger).
      const centre = (xs) => (Math.min(...xs) + Math.max(...xs)) / 2;
      expect(Math.abs(centre(top) - centre(low))).toBeLessThanOrEqual(50);
    });
  }
});

describe('the product picture', () => {
  it('comes from the product’s own files, and names the product when there is no picture yet', () => {
    expect(thumbSource({ kind: 'web', entry: 'game/index.html', files: ['game/index.html'], updatedAt: 5 })).toEqual({ type: 'page', entry: 'game/index.html', at: 5 });
    expect(thumbSource({ kind: 'web', entry: 'art/logo.svg', files: ['art/logo.svg'] })).toMatchObject({ type: 'image' });
    expect(thumbSource({ kind: 'document', entry: 'r.md', files: ['r.md'], projectId: 'p', name: 'Report' })).toMatchObject({ type: 'doc', projectId: 'p', entry: 'r.md', title: 'Report' });
    // A teammate's document has no files on this computer: still a page, with its name.
    expect(thumbSource({ kind: 'document', entry: 'r.md', name: 'Plane Race 1v1 guide', shared: { key: 'k' } })).toEqual({ type: 'doc', entry: null, projectId: null, at: 0, title: 'Plane Race 1v1 guide' });
    expect(thumbSource({ kind: 'app', id: 'game', projectId: 'p', app: { host: 'h1', status: { state: 'running' } } })).toMatchObject({ type: 'app', host: 'h1', projectId: 'p', productId: 'game' });
    // A stopped app: its last still from this computer, found by project and product, else its name.
    expect(thumbSource({ kind: 'app', id: 'game', projectId: 'p', name: 'plane-race-1v1', app: { status: { state: 'stopped' } } })).toEqual({ type: 'none', app: 'stopped', title: 'plane-race-1v1', projectId: 'p', productId: 'game' });
    expect(thumbSource({ kind: 'app', app: { status: { state: 'stopped' } } })).toEqual({ type: 'none', app: 'stopped', title: '' });
    expect(thumbSource({ kind: 'web', entry: 'x/index.html', files: [], name: 'Site' })).toEqual({ type: 'none', title: 'Site' });
  });
  it('gives a document its title and first lines, without Markdown', () => {
    expect(docGlance('# Plane Race 1v1 — **rules**\n\nTwo players race [planes](http://x) ![a](a.png) around a track.\n\n- one\n- two', 'Guide')).toEqual({ title: 'Plane Race 1v1 — rules', body: 'Two players race planes around a track. one two' });
    expect(docGlance('Plain text from a PDF', 'Report')).toEqual({ title: 'Report', body: 'Plain text from a PDF' });
    expect(docGlance(null, 'Report')).toEqual({ title: 'Report', body: '' });
  });
});

describe('what the boxes and their details say', () => {
  it('says "You" once when you have no name, and your name over "You" when you do', () => {
    expect(peopleFor({})[0]).toMatchObject({ name: 'You', line: '' });
    expect(peopleFor({ selfName: 'You' })[0]).toMatchObject({ name: 'You', line: '' });
    expect(peopleFor({ selfName: 'Philip' })[0]).toMatchObject({ name: 'Philip', line: 'You' });
    expect(peopleFor({ busy: true })[0]).toMatchObject({ name: 'You', line: 'Working' });
  });

  it('gives your box the presence your friends see, and no dot when you are not signed in', () => {
    expect(peopleFor({ selfName: 'Philip', selfPresence: 'online' })[0].presence).toBe('online');
    expect(peopleFor({ selfName: 'Philip', selfPresence: 'away' })[0].presence).toBe('away');
    expect(peopleFor({ selfPresence: 'none' })[0].presence).toBe('none');
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain("selfPresence:teamsView?.status!=='signed_in'?'none':teamsView.myStatus?.state==='away'?'away':'online'");
    const css = readFileSync(new URL('./tree.css', import.meta.url), 'utf8');
    expect(css).toContain('.pt-person.is-none .pt-presence{display:none}');
  });

  it('names the models each AI offers here, instead of explaining boxes', () => {
    const tree = projectTree({ tools: [{ provider: 'claude', models: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }, { id: 'claude-opus-5-5' }] }, { provider: 'codex', models: [{ id: 'gpt-5.5' }] }] });
    expect(tree.families.find((f) => f.id === 'claude').models).toEqual(['Sonnet 5.5', 'Opus 5.5']);
    expect(tree.families.find((f) => f.id === 'openai').models).toEqual(['GPT-5.5']);
    expect(modelList(['A', 'B'])).toBe('A, B');
    expect(modelList(['A', 'B', 'C', 'D', 'E', 'F'])).toBe('A, B, C, D and 2 more');
    expect(modelList([])).toBe('Shown as its own box while it works.');
  });

  it('gives a person a status and a role, never "Who: You"', () => {
    const src = readFileSync(new URL('./ProjectTree.jsx', import.meta.url), 'utf8');
    expect(src).not.toContain("{ label: 'Who', value: 'You' }");
    expect(src).toContain("{ label: 'Models', value: modelList(f.models) }");
    expect(src).toContain('{line && <span className="pt-line">{line}</span>}');
  });

  it('closes a box\'s details with Escape, and sends focus from the details back to the box', () => {
    const src = readFileSync(new URL('./ProjectTree.jsx', import.meta.url), 'utf8');
    expect(src).toContain("if (e.key !== 'Escape' || !picked || e.defaultPrevented) return;");
    expect(src).toContain("stage.current?.querySelector('.pt-world [aria-pressed=\"true\"], .pt-world [aria-expanded=\"true\"]')?.focus({ preventScroll: true });");
    expect(src).toContain('ref={stage} onKeyDown={escape} onPointerDown={down}');
  });
});

describe('the tree is worked out again only when what it shows changes', () => {
  const user = { id: 'u1', kind: 'user', text: 'Hi' };
  const reply = { id: 'a1', kind: 'assistant', status: 'streaming', text: 'Hel', working: { model: 'claude-sonnet-5-6' } };

  it('keeps the messages while a reply only grows by a word', () => {
    const before = [user, reply];
    expect(sameForTree(before, [user, { ...reply, text: 'Hello there' }])).toBe(true);
    expect(sameForTree(before, before)).toBe(true);
  });

  it('works it out again when the reply gets its first text, changes state or the list changes', () => {
    const quiet = [user, { ...reply, text: '' }];
    expect(sameForTree(quiet, [user, { ...reply, text: 'H' }])).toBe(false);
    expect(sameForTree([user, reply], [user, { ...reply, status: 'done' }])).toBe(false);
    expect(sameForTree([user, reply], [user, { ...reply, working: { model: 'claude-sonnet-5-6' } }])).toBe(false);
    expect(sameForTree([user, reply], [user, reply, { id: 'u2', kind: 'user', text: 'More' }])).toBe(false);
    expect(sameForTree([user, reply], [user, { ...reply, agents: [] }])).toBe(false);
    expect(sameForTree(null, [user])).toBe(false);
  });

  it('treats new lists with the same content as the same', () => {
    expect(sameData([{ id: 't', models: [{ id: 'm' }] }], [{ id: 't', models: [{ id: 'm' }] }])).toBe(true);
    expect(sameData([{ id: 't', models: [{ id: 'm' }] }], [{ id: 't', models: [{ id: 'n' }] }])).toBe(false);
    expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameData([1], { 0: 1 })).toBe(false);
  });

  it('is used by the tree view for its messages, tools, people and products', () => {
    const src = readFileSync(new URL('./ProjectTree.jsx', import.meta.url), 'utf8');
    expect(src).toContain('const shown = useKept(messages, sameForTree);');
    expect(src).toContain('projectTree({ tools: keptTools, catalog, messages: shown, graph, lead, people: keptPeople, products: keptProducts, partners, customer: customer || isCustomerApp(keptTools) })');
  });
});

describe('a narrow tree (a phone)', () => {
  const { mid } = WORLD;
  const half = NARROW_TREE.COL / 2;
  // Points along a path: its corners, and curves sampled.
  const points = (d) => {
    const out = [];
    let x = 0, y = 0;
    for (const [, cmd, args] of d.matchAll(/([MVHQC])([^MVHQC]*)/g)) {
      const n = (args.match(/-?\d+(\.\d+)?/g) || []).map(Number);
      if (cmd === 'M') [x, y] = n;
      else if (cmd === 'V') y = n[0];
      else if (cmd === 'H') x = n[0];
      else {
        const p = [[x, y]];
        for (let i = 0; i < n.length; i += 2) p.push([n[i], n[i + 1]]);
        for (let t = 0.05; t <= 1.001; t += 0.05) {
          let q = p;
          while (q.length > 1) q = q.slice(1).map((b, i) => [q[i][0] + (b[0] - q[i][0]) * t, q[i][1] + (b[1] - q[i][1]) * t]);
          out.push({ x: q[0][0], y: q[0][1] });
        }
        [x, y] = p.at(-1);
      }
      out.push({ x, y });
    }
    // The straight stretches between the corners too.
    return out.flatMap((p, i) => (i ? Array.from({ length: 8 }, (_, k) => ({ x: out[i - 1].x + (p.x - out[i - 1].x) * (k + 1) / 8, y: out[i - 1].y + (p.y - out[i - 1].y) * (k + 1) / 8 })) : [p]));
  };
  const rects = (layout) => Object.entries(layout.pos).map(([id, p]) => ({ id, ...BOX[layout.kinds[id]], x: p.x, y: p.y }));
  // Every line starts and ends on the borders of its two boxes, and (clear) passes behind no other box.
  const meets = (layout, behind = false) => {
    const boxes = rects(layout);
    for (const e of layout.edges) {
      const ps = points(e.d);
      const a = layout.pos[e.from], b = layout.pos[e.to];
      expect(ps[0].x).toBeCloseTo(a.x, 0);
      expect(ps[0].y).toBeCloseTo(a.y + BOX[layout.kinds[e.from]].h / 2, 0);
      expect(ps.at(-1).x).toBeCloseTo(b.x, 0);
      expect(ps.at(-1).y).toBeCloseTo(b.y - BOX[layout.kinds[e.to]].h / 2, 0);
      if (!behind) continue;
      for (const r of boxes) {
        if (r.id === e.from || r.id === e.to) continue;
        const at = ps.find((p) => Math.abs(p.x - r.x) < r.w / 2 - 1 && Math.abs(p.y - r.y) < r.h / 2 - 1);
        expect(at, `${e.id} runs behind ${r.id}`).toBeUndefined();
      }
    }
  };
  const clear = (layout) => meets(layout, true);
  const working = (models) => {
    const tasks = models.map((m, i) => ({ id: `t${i}`, title: `T${i}`, status: 'working' }));
    return projectTree({ tools, catalog, customer: true, messages: [runMessage('running', models.map((m, i) => out(`t${i}`, 'work', m, { startedAt: i + 1 })), tasks)] });
  };

  it('stands the families in pairs on both sides of a trunk from Orqestra, and a last one alone under it', () => {
    expect(narrowFamilies(['a', 'b', 'c'])).toEqual({ a: { x: mid - half, y: 252, row: 0 }, b: { x: mid + half, y: 252, row: 0 }, c: { x: mid, y: 252 + NARROW_TREE.STEP, row: 1 } });
    const layout = treeLayout(projectTree({ tools, catalog, customer: true }), { narrow: true });
    const fams = Object.keys(layout.pos).filter((id) => layout.kinds[id] === 'fam');
    expect(fams).toHaveLength(9);
    expect(fams.slice(0, 8).map((id) => layout.pos[id].x - mid)).toEqual([-half, half, -half, half, -half, half, -half, half]);
    expect(layout.pos['fam:glm']).toEqual({ x: mid, y: 252 + 4 * NARROW_TREE.STEP });
    // The rails run down the trunk, between the two columns, and step out above each row.
    for (const e of layout.edges.filter((x) => x.from === 'orq')) expect(e.d.startsWith(`M ${mid} ${WORLD.ORQ + BOX.orq.h / 2} V `)).toBe(true);
    clear(layout);
  });

  it('hangs work in two columns under the families, its lines never behind another box', () => {
    const layout = treeLayout(working(['claude-sonnet-5-5', 'gpt-6.2-sol', 'claude-haiku-5-5', 'deepseek-v4-pro', 'gpt-6.2-sol', 'claude-sonnet-5-5', 'kimi-k3']), { narrow: true });
    const agents = Object.keys(layout.pos).filter((id) => layout.kinds[id] === 'agent');
    expect(agents).toHaveLength(7);
    expect(new Set(agents.map((id) => layout.pos[id].x))).toEqual(new Set([mid - half, mid + half]));
    // Below the last family row.
    const lowest = Math.max(...Object.keys(layout.pos).filter((id) => layout.kinds[id] === 'fam').map((id) => layout.pos[id].y));
    for (const id of agents) expect(layout.pos[id].y - BOX.agent.h / 2).toBeGreaterThan(lowest + BOX.fam.h / 2 + NARROW_TREE.GAP);
    clear(layout);
    // Part-way through a move (boxes on their way), every line still meets its boxes.
    const before = treeLayout(working(['claude-sonnet-5-5', 'gpt-6.2-sol']), { narrow: true });
    for (const t of [0.3, 0.7]) meets(relayout(layout, between(before.pos, layout.pos, t)));
  });

  it('fits a phone at almost full size, as wide with work as without, so the camera keeps still', () => {
    const idle = treeLayout(projectTree({ tools: [], catalog }), { narrow: true });
    const busy = treeLayout(working(['claude-sonnet-5-5', 'gpt-6.2-sol', 'deepseek-v4-pro']), { narrow: true });
    expect(busy.bounds.w).toBe(idle.bounds.w);
    expect((390 - 16) / idle.bounds.w).toBeGreaterThan(0.85);
    expect((390 - 16) / treeLayout(projectTree({ tools: [], catalog }), { compact: true }).bounds.w).toBeLessThan(0.6);
    expect([idle.narrow, idle.compact]).toEqual([true, false]);
    clear(idle);
  });

  it('leaves the wide tree as it was', () => {
    const tree = working(['claude-sonnet-5-5', 'gpt-6.2-sol']);
    expect(treeLayout(tree, { narrow: false })).toEqual(treeLayout(tree));
    expect(treeLayout(tree).slim).toBeNull();
  });

  it('is chosen by the panel width, fitted to the width, and dragged from anywhere, boxes too', () => {
    const src = readFileSync(new URL('./ProjectTree.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(NARROW_TREE.below).toBe(560);
    expect(src).toContain('const thin = w < NARROW_TREE.below;');
    expect(src).toContain('const z = Math.max(MIN_ZOOM, Math.min((w - 16) / b.w, thin ? 1.15 : (h - 56) / b.h, 1.15));');
    // A drag that starts on a box pans once it moves, and the click that ends it opens nothing.
    expect(src).toContain("if (e.button !== 0 || e.target.closest('.pt-details')) return;");
    expect(src).toContain('if (!d.moved && d.onBox) e.currentTarget.setPointerCapture?.(e.pointerId);');
    expect(src).toContain("onClick={(e) => { e.stopPropagation(); if (!tapped()) return; setPicked(picked === item.id ? null : item.id);");
    // A family's count of finished jobs sits on its outer half, clear of the trunk's rails and the lines down the side.
    expect(src).toContain("className={`pt-hist${layout.narrow && Math.abs(at.x - WORLD.mid) > 1 ? (at.x < WORLD.mid ? ' is-left' : ' is-right') : ''}`}");
    const css = readFileSync(new URL('./tree.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(css).toContain('.is-narrow .pt-hist.is-left{left:auto;right:8px}');
  });

  it('turns a line leaving a family near it and a rail to the family below near that one, apart in the space between', () => {
    const layout = treeLayout(working(['claude-sonnet-5-5', 'gpt-6.2-sol']), { narrow: true });
    const exit = layout.slim.exits['fam:openai'];
    const below = layout.pos['fam:deepseek'];
    // OpenAI has DeepSeek under it: its lines go out through the space between them, 10 px under OpenAI.
    expect(exit.gap).toBe(layout.pos['fam:openai'].y + BOX.fam.h / 2 + NARROW_TREE.GAP);
    const rail = layout.edges.find((e) => e.from === 'orq' && e.to === 'fam:deepseek');
    const railY = below.y - BOX.fam.h / 2 - NARROW_TREE.GAP;
    expect(rail.d).toContain(`H ${below.x - 8} Q ${below.x} ${railY} ${below.x} ${railY + 8}`);
    expect(railY - exit.gap).toBeGreaterThanOrEqual(10);
  });
});

describe('two fingers on the tree', () => {
  const start = { cam: { x: 10, y: 20, z: 1 }, a: { x: 100, y: 200 }, b: { x: 200, y: 200 } };
  // The point of the world under the fingers' middle.
  const world = (cam, m) => ({ x: (m.x - cam.x) / cam.z, y: (m.y - cam.y) / cam.z });

  it('zooms by how far apart the fingers move, around the point between them', () => {
    const cam = pinchCamera(start, { x: 50, y: 200 }, { x: 250, y: 200 });
    expect(cam.z).toBeCloseTo(2);
    const before = world(start.cam, { x: 150, y: 200 });
    const after = world(cam, { x: 150, y: 200 });
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    // Fingers that come together zoom out.
    expect(pinchCamera(start, { x: 125, y: 200 }, { x: 175, y: 200 }).z).toBeCloseTo(0.5);
  });

  it('moves the tree with the fingers, and keeps the zoom within its limits', () => {
    const moved = pinchCamera(start, { x: 100, y: 260 }, { x: 200, y: 260 });
    expect(moved).toEqual({ z: 1, x: 10, y: 80 });
    expect(pinchCamera(start, { x: 0, y: 0 }, { x: 2000, y: 0 }, 0.25, 2.2).z).toBe(2.2);
    expect(pinchCamera(start, { x: 150, y: 200 }, { x: 151, y: 200 }, 0.25, 2.2).z).toBe(0.25);
    // Two fingers at one point never divide by nothing.
    expect(Number.isFinite(pinchCamera({ ...start, b: start.a }, start.a, start.b).z)).toBe(true);
  });

  it('turns a drag into a pinch when a second finger comes down, and opens nothing when they lift', () => {
    const src = readFileSync(new URL('./ProjectTree.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(src).toContain('pinch.current = fingers.current.size === 2 ? { cam: camera, a, b } : null;');
    expect(src).toContain('setCamera(pinchCamera(pinch.current, a, b, MIN_ZOOM, MAX_ZOOM));');
    expect(src).toContain("onPointerCancel={(e) => { fingers.current.delete(e.pointerId); pinch.current = null; drag.current = null; }}");
    // The page itself never zooms or scrolls under the fingers: the tree takes the touch.
    expect(readFileSync(new URL('./tree.css', import.meta.url), 'utf8')).toMatch(/\.project-tree\{[^}]*touch-action:none/);
  });
});

import { agentDoing } from './project-tree.mjs';
// Philip 31 Dec: the tree said only which AI worked; each working box now says what it does, like a status line.
describe('agentDoing', () => {
  it('names the file being written or edited, from the answer so far', () => {
    expect(agentDoing({ text: 'Plan: fix it.\n<orqestra-file path="src/game.js">\nconst a = 1;' })).toBe('Writing game.js');
    expect(agentDoing({ text: '<orqestra-file path="a.js">\nx\n</orqestra-file>\n<orqestra-edit path="web\\\\menu.css">\n' })).toBe('Editing menu.css');
    expect(agentDoing({ text: '<orqestra-file path="a.js">\nx\n</orqestra-file>\nDone.' })).toBe('Finishing up');
  });
  it('uses the provider signs of life before anything is written', () => {
    expect(agentDoing({})).toBe('Reading the task');
    expect(agentDoing({ slow: { activity: 'tool' } })).toBe('Exploring the code');
    expect(agentDoing({ slow: { activity: 'thinking' } })).toBe('Thinking it through');
    expect(agentDoing({ text: 'x', slow: { checking: true } })).toBe('Quiet, checking on it');
    expect(agentDoing({ waitingContext: true })).toBe('Waiting for files');
    expect(agentDoing({ text: 'I will change the loop.' })).toBe('Writing its answer');
  });
  it('says where a review is', () => {
    expect(agentDoing({ review: true })).toBe('Reading the work');
    expect(agentDoing({ review: true, text: 'Looks fine so far' })).toBe('Checking the work');
    expect(agentDoing({ review: true, text: 'ok <orqestra-review>{"approved":' })).toBe('Writing its verdict');
  });
  it('puts it on the working box only', () => {
    const run = { id: 'r', status: 'running', tasks: [{ id: 't1', title: 'Fix the loop', status: 'working' }, { id: 't2', title: 'Menu', status: 'done' }], slow: [],
      outputs: [{ taskId: 't1', agentId: 'a', kind: 'work', attempt: 1, model: 'sonnet', tool: 'claude', text: '<orqestra-file path="loop.js">\n', done: false, startedAt: 1000, at: 2000 },
        { taskId: 't2', agentId: 'b', kind: 'work', attempt: 1, model: 'sonnet', tool: 'claude', text: 'ok', done: true, startedAt: 1000, at: 61000 }] };
    const tree = projectTree({ messages: [{ id: 'm', kind: 'team', run }] });
    const live = tree.work.find((w) => w.taskId === 't1');
    expect(live).toMatchObject({ line: 'Fix the loop', doing: 'Writing loop.js' });
    expect(tree.work.some((w) => w.taskId === 't2')).toBe(false);
  });
});

import { addOutput } from './live-chat.mjs';

describe('the product stays under the model that started it', () => {
  // Philip 1 Jan: the product box jumped between the builders' columns while they wrote, because its maker was
  // picked by the last time each one wrote (o.at), which every streamed word moves.
  const tasks = [
    { id: 't1', title: 'Physics', status: 'working', files: [{ path: 'game/physics.js' }], product: 'p1' },
    { id: 't2', title: 'Server', status: 'working', files: [{ path: 'game/server.js' }], product: 'p1' },
    { id: 't3', title: 'Tracks', status: 'working', files: [{ path: 'game/tracks.js' }], product: 'p1' },
  ];
  const agents = [['t1', 'a1', 'claude-haiku-4-5', 'claude'], ['t2', 'a2', 'gpt-6.3', 'codex'], ['t3', 'a3', 'gpt-6.3', 'codex']];
  const tools = [{ id: 'claude', models: [{ id: 'claude-haiku-4-5' }] }, { id: 'codex', models: [{ id: 'gpt-6.3' }] }];
  const products = [{ id: 'p1', name: 'Racing game', kind: 'app', building: true, plannedIds: ['p1'], entry: 'game/index.html', progress: { done: 0, total: 3 } }];
  it('keeps the same maker and place while the builders take turns writing', () => {
    let outputs = [];
    let t = 1000;
    for (const [taskId, agentId, model, tool] of agents) outputs = addOutput(outputs, { taskId, agentId, kind: 'work', text: 'x', model, tool }, (t += 10));
    const seen = new Set();
    for (let step = 0; step < 6; step += 1) {
      const [taskId, agentId, model, tool] = agents[step % 3];
      outputs = addOutput(outputs, { taskId, agentId, kind: 'work', text: 'x'.repeat(step + 2), model, tool }, (t += 100));
      const tree = projectTree({ tools, messages: [{ id: 'm1', kind: 'team', run: { status: 'running', tasks, outputs } }], products, now: t });
      const p = tree.products[0];
      seen.add(`${p.maker}@${Math.round(treeLayout(tree, {}).pos[p.id].x)}`);
    }
    expect(seen.size).toBe(1);
    expect([...seen][0]).toContain(':a1:');
  });
});
