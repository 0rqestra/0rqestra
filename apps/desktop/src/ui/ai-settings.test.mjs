import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AI_SETTINGS_KEY, MAX_INSTRUCTIONS, agentToolsOn, cleanAISettings, orchestrationOf, creditsOffer, dollars, forTeam, modelsOffWith, orqestraAIView, planOffers, readAISettings, saveAISettings, toggleAI, usageSummary, withRefillDay } from './ai-settings.mjs';
import { modelLabel } from './reply-facts.mjs';
import { MAX_INSTRUCTIONS as MAIN_MAX_INSTRUCTIONS } from '../main/chat-service.ts';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

describe('AI settings', () => {
  it('defaults to every AI on and Balanced, and keeps only known values', () => {
    expect(readAISettings(memory())).toEqual({ off: [], offModels: [], mode: 'balanced', teamSize: 'auto', noRetention: false, quickFix: false, instructions: '', budgetMode: 'adaptive', plannedRequests: 100, hardRequestLimit: null, autoResume: true, autoRecovery: true, replaceAgents: true, maxAgents: null });
    expect(cleanAISettings({ off: ['kimi', 'kimi', 'evil', 3], mode: 'turbo' })).toEqual({ off: ['kimi'], offModels: [], mode: 'balanced', teamSize: 'auto', noRetention: false, quickFix: false, instructions: '', budgetMode: 'adaptive', plannedRequests: 100, hardRequestLimit: null, autoResume: true, autoRecovery: true, replaceAgents: true, maxAgents: null });
  });
  it('saves and reads back, and survives storage that throws', () => {
    const s = memory();
    expect(saveAISettings(s, { off: ['copilot'], mode: 'economy', teamSize: 'auto', noRetention: false })).toBe(true);
    expect(JSON.parse(s.getItem(AI_SETTINGS_KEY))).toEqual({ off: ['copilot'], offModels: [], mode: 'economy', teamSize: 'auto', noRetention: false, quickFix: false, instructions: '', budgetMode: 'adaptive', plannedRequests: 100, hardRequestLimit: null, autoResume: true, autoRecovery: true, replaceAgents: true, maxAgents: null });
    expect(readAISettings(s)).toEqual({ off: ['copilot'], offModels: [], mode: 'economy', teamSize: 'auto', noRetention: false, quickFix: false, instructions: '', budgetMode: 'adaptive', plannedRequests: 100, hardRequestLimit: null, autoResume: true, autoRecovery: true, replaceAgents: true, maxAgents: null });
    const broken = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
    expect(readAISettings(broken)).toEqual({ off: [], offModels: [], mode: 'balanced', teamSize: 'auto', noRetention: false, quickFix: false, instructions: '', budgetMode: 'adaptive', plannedRequests: 100, hardRequestLimit: null, autoResume: true, autoRecovery: true, replaceAgents: true, maxAgents: null });
    expect(saveAISettings(broken, {})).toBe(false);
  });
  it('keeps the orchestration settings and never allows more than nine agents besides the Manager', () => {
    expect(cleanAISettings({ autoRecovery: false, replaceAgents: false, maxAgents: 40 })).toMatchObject({ autoRecovery: false, replaceAgents: false, maxAgents: 9 });
    expect(cleanAISettings({ maxAgents: -1 }).maxAgents).toBeNull();
    expect(orchestrationOf(cleanAISettings({ maxAgents: 3 }))).toEqual({ autoRecovery: true, replaceAgents: true, maxAgents: 3 });
    expect(orchestrationOf(cleanAISettings({}))).toEqual({ autoRecovery: true, replaceAgents: true });
  });
  it('lets team agents use tools by default in Orqestra Dev only, and sends the choice with a run', () => {
    expect(agentToolsOn(cleanAISettings({}), false)).toBe(true);
    expect(agentToolsOn(cleanAISettings({}), true)).toBe(false);
    expect(agentToolsOn(cleanAISettings({ agentTools: false }), false)).toBe(false);
    expect(agentToolsOn(cleanAISettings({ agentTools: true }), true)).toBe(true);
    expect(cleanAISettings({ agentTools: 'yes' })).not.toHaveProperty('agentTools');
    expect(orchestrationOf(cleanAISettings({}), false)).toEqual({ autoRecovery: true, replaceAgents: true, agentTools: true });
    expect(orchestrationOf(cleanAISettings({}), true)).toEqual({ autoRecovery: true, replaceAgents: true });
    // Without the app's flavour nothing turns tools on by itself.
    expect(orchestrationOf(cleanAISettings({}))).not.toHaveProperty('agentTools');
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    // A start and a retry send the whole set; the Manager's message and the Planner's request send the tools choice, so
    // they plan in the work mode's shape (main/team/work-mode.ts).
    expect(app.match(/\.\.\.orchestrationOf\(aiSettings,flavor\.commercial\)/g)).toHaveLength(2);
    expect(app.match(/orchestrationOf\(aiSettings,flavor\.commercial\)\.agentTools\?\{agentTools:true\}:\{\}/g)).toHaveLength(2);
  });
  it('keeps the instructions for every chat as written, up to the limit, and nothing that is not text', () => {
    expect(cleanAISettings({ instructions: 'Answer in Swedish.\nKeep it short.' }).instructions).toBe('Answer in Swedish.\nKeep it short.');
    expect(cleanAISettings({ instructions: 'x'.repeat(MAX_INSTRUCTIONS + 50) }).instructions).toHaveLength(MAX_INSTRUCTIONS);
    for (const v of [5, null, undefined, ['a'], { a: 1 }]) expect(cleanAISettings({ instructions: v }).instructions).toBe('');
    const s = memory();
    saveAISettings(s, { instructions: 'I build games in JavaScript.' });
    expect(readAISettings(s).instructions).toBe('I build games in JavaScript.');
  });
  it('sends the instructions with each chat message, and lets the person edit them under Settings → General', () => {
    expect(MAX_INSTRUCTIONS).toBe(MAIN_MAX_INSTRUCTIONS);
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(app).toContain('notifyOnCompletion:true,...(aiSettings.instructions?.trim()?{instructions:aiSettings.instructions}:{}),');
    const shell = readFileSync(new URL('./Shell.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const general = shell.slice(shell.indexOf("{tab === 'general' && <>"), shell.indexOf("{tab === 'account'"));
    expect(general).toContain('<strong>Instructions for every chat</strong>');
    expect(general).toContain("maxLength={MAX_INSTRUCTIONS} value={aiSettings.instructions || ''}");
    expect(general).toContain('onAISettings?.({ ...aiSettings, instructions: e.target.value })');
  });
  it('keeps quick fixes off unless they were switched on', () => {
    expect(cleanAISettings({ quickFix: true }).quickFix).toBe(true);
    for (const v of ['yes', 1, null, undefined]) expect(cleanAISettings({ quickFix: v }).quickFix).toBe(false);
  });
  it('switches an AI off and on for the team only', () => {
    let s = toggleAI({ off: [], mode: 'balanced' }, 'kimi', false);
    expect(s.off).toEqual(['kimi']);
    expect(forTeam([{ provider: 'claude' }, { provider: 'kimi' }], s).map((x) => x.provider)).toEqual(['claude']);
    s = toggleAI(s, 'kimi', true);
    expect(s.off).toEqual([]);
  });
});

describe('usageSummary', () => {
  const dec = new Date(2026, 11, 3).getTime();
  const nov = new Date(2026, 10, 20).getTime();
  const run = (startedAt, entries) => ({ kind: 'team', run: { startedAt, usageEntries: entries } });
  const e = (tool, i, o) => ({ tool, inputTokens: i, outputTokens: o });
  const projects = [
    { id: 'p1', name: 'App', chatId: 'c0', messages: [run(dec, [e('codex', 100, 10), e('claude', 50, 5), e('codex', null, null)]), { kind: 'assistant', status: 'done', startedAt: dec, provider: 'claude', usage: { inputTokens: 7, outputTokens: 3 } }], chats: [{ id: 'c0' }, { id: 'c1', messages: [run(dec, [e('gemini', 1, 1)])] }] },
    { id: 'p2', name: 'Old', messages: [run(nov, [e('codex', 999, 999)])] },
  ];
  const sum = usageSummary(projects, dec);
  it('counts this month only, from team runs and chat answers in every chat', () => {
    expect(sum.calls).toBe(5);
    expect(sum.teamCalls).toBe(4);
    expect(sum.chatCalls).toBe(1);
    expect(sum.projects).toEqual([{ id: 'p1', name: 'App', calls: 5 }]);
  });
  it('adds what Orqestra AI reported it charged, and never makes a cost up for an answer without one', () => {
    const own = usageSummary([{ id: 'p', name: 'P', messages: [run(dec, [{ tool: 'orqestra-ai', inputTokens: 10, outputTokens: 2, costMicros: 1234 }, { tool: 'orqestra-ai', inputTokens: 5, outputTokens: 1, costMicros: 66 }]), { kind: 'assistant', status: 'done', startedAt: dec, provider: 'orqestra-ai', usage: { inputTokens: 1, outputTokens: 1, chargedMicros: 700 } }, { kind: 'assistant', status: 'done', startedAt: dec, provider: 'conn_x', usage: { inputTokens: 1, outputTokens: 1 } }] }], dec);
    expect(own.chargedMicros).toBe(2000);
    expect(own.charged).toBe(3);
    expect(own.calls).toBe(4);
    expect(sum.chargedMicros).toBe(0);
  });
  it('adds only reported tokens and says how many were not reported', () => {
    expect(sum.inputTokens).toBe(158);
    expect(sum.outputTokens).toBe(19);
    expect(sum.unreported).toBe(1);
  });
  it('splits the work per AI, largest first', () => {
    expect(sum.tools.map((t) => [t.tool, t.calls])).toEqual([['codex', 2], ['claude', 2], ['gemini', 1]]);
    expect(sum.tools[0].share).toBeCloseTo(0.4);
  });
  it('is empty without anything this month', () => {
    expect(usageSummary([], dec)).toMatchObject({ calls: 0, tools: [], projects: [] });
  });
  it('shows each chat and project on a row of its own, and your own connection by its name', () => {
    // Joined with " · ", "Chats: 4 · Branch · Plan: 2" could not be read: a branch's name has a " · " of its own.
    const page = readFileSync(new URL('./AddAI.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(page).toContain('<h3>By chat and project</h3>');
    expect(page).toContain('<li key={p.id}><span title={p.name}>{p.name}</span><em>{number(p.calls)}</em></li>');
    expect(page).not.toContain(".join(' · ')}</p>}");
    expect(page).toContain("connections.find((c) => c.id === tool)?.name || (tool.startsWith('conn_') ? 'Own AI connection' : tool)");
    expect(page.match(/<span className="billing-bar-name">[^\n]*\{toolName\(t\.tool\)\}<\/span>/g)).toHaveLength(2);
    expect(page.match(/<UsageCard projects=\{projects\} now=\{now\} connections=\{connections\}/g)).toHaveLength(2);
  });
});

describe('Orqestra AI card', () => {
  it('shows dollars from micro-dollars, and a tiny amount is not shown as nothing', () => {
    expect(dollars(1_000_000)).toBe('$1.00');
    expect(dollars(0)).toBe('$0.00');
    expect(dollars(42)).toBe('under $0.01');
    expect(dollars(19_999_958)).toBe('$20.00');
  });
  it('shows the state with no numbers until it is on and the credits are read', () => {
    for (const state of ['off', 'no_backend', 'signed_out', 'not_enabled', 'unreachable', 'checking', 'nonsense']) {
      const v = orqestraAIView({ state, billing: { plan: 'free', balanceMicros: 5 } });
      expect(v.credits).toBeNull();
      expect(v.text.length).toBeGreaterThan(10);
    }
    expect(orqestraAIView({ state: 'signed_out' }).pill).toBe('Sign in');
    expect(orqestraAIView({ state: 'ready', billing: null, models: ['claude-x'] })).toMatchObject({ pill: 'On', credits: null, note: expect.stringContaining('could not be read'), models: ['claude-x'] });
  });
  it('shows what is left, what was used and per model, from the server', () => {
    const v = orqestraAIView({ state: 'ready', models: ['claude-x'], billing: { plan: 'free', planMicros: 1_000_000, balanceMicros: 250_000, spentMicros: 750_000, budgetMicros: null, periodStart: '2026-12-01', paymentsMode: 'test', models: [{ provider: 'anthropic', model: 'claude-x', requests: 3, inputTokens: 1200, outputTokens: 300, chargedMicros: 750_000 }] } });
    expect(v.credits).toEqual({ plan: 'Free', left: '$0.25', of: '$1.00', used: '$0.75', periodStart: '2026-12-01', share: 0.25, budget: null, test: true, models: [{ provider: 'anthropic', model: 'claude-x', requests: 3, inputTokens: 1200, outputTokens: 300, charged: '$0.75' }] });
  });
});

import { modelChoices, toggleModel } from './ai-settings.mjs';
import { familyOf } from './project-tree.mjs';

describe('Settings → AI: models switched on and off', () => {
  const base = cleanAISettings({});
  const statuses = [
    { provider: 'orqestra-ai', name: 'Orqestra AI', signedIn: true, models: [{ id: 'claude-sonnet-5-5' }, { id: 'gpt-6.2-sol' }] },
    { provider: 'codex', name: 'Codex', signedIn: true, models: [] },
    { provider: 'kimi', name: 'Kimi', signedIn: false, models: [{ id: 'kimi-k3' }] },
  ];
  it('keeps switched-off models by id, without duplicates or junk', () => {
    expect(cleanAISettings({ offModels: ['gpt-6.2-sol', 'gpt-6.2-sol', 'bad id', 7] }).offModels).toEqual(['gpt-6.2-sol']);
    const off = toggleModel(base, 'gpt-6.2-sol', false);
    expect(off.offModels).toEqual(['gpt-6.2-sol']);
    expect(toggleModel(off, 'gpt-6.2-sol', true).offModels).toEqual([]);
  });
  it('leaves switched-off models out of the team and the tree, and drops a tool with none left', () => {
    const off = toggleModel(base, 'gpt-6.2-sol', false);
    expect(forTeam(statuses, off)[0].models.map((m) => m.id)).toEqual(['claude-sonnet-5-5']);
    const none = toggleModel(off, 'claude-sonnet-5-5', false);
    expect(forTeam(statuses, none).map((s) => s.provider)).toEqual(['codex', 'kimi']);
    // A tool that lists no models is never dropped by a model switch.
    expect(forTeam(statuses, none).find((s) => s.provider === 'codex')).toBe(statuses[1]);
  });
  it('lists every usable model once, with its company and whether it is on, including ones main switched off', () => {
    const listed = [{ id: 'claude-sonnet-5-5', allowed: true }, { id: 'gpt-6.2-sol', allowed: false }, { id: 'deepseek-v4', allowed: true }];
    const rows = modelChoices(statuses, listed, toggleModel(base, 'gpt-6.2-sol', false), familyOf);
    expect(rows.map((r) => [r.id, r.family, r.on])).toEqual([['claude-sonnet-5-5', 'claude', true], ['gpt-6.2-sol', 'openai', false], ['deepseek-v4', 'deepseek', true]]);
    // Signed-out tools and tools switched off are not listed.
    expect(modelChoices(statuses, [], base, familyOf).map((r) => r.id)).toEqual(['claude-sonnet-5-5', 'gpt-6.2-sol']);
    expect(modelChoices(statuses, null, cleanAISettings({ off: ['kimi'] }), familyOf).some((r) => r.id === 'kimi-k3')).toBe(false);
  });
});

describe("team size for a run (step 4)", () => {
  it("keeps auto, solo or team, and anything else becomes auto", () => {
    expect(cleanAISettings({ teamSize: 'solo' }).teamSize).toBe('solo');
    expect(cleanAISettings({ teamSize: 'team' }).teamSize).toBe('team');
    expect(cleanAISettings({ teamSize: 'huge' }).teamSize).toBe('auto');
  });
});

describe('data rules: no mandatory retention', () => {
  it('is kept as a plain yes or no, off by default', () => {
    expect(cleanAISettings({}).noRetention).toBe(false);
    expect(cleanAISettings({ noRetention: true }).noRetention).toBe(true);
    expect(cleanAISettings({ noRetention: 'yes' }).noRetention).toBe(false);
  });
  it('shows what a model keeps, and turns it off with the reason when the rules forbid it', () => {
    const listed = [{ id: 'claude-sonnet-5-5', allowed: true }, { id: 'claude-fable-5-2', allowed: true, retentionDays: 30 }];
    const open = modelChoices([], listed, cleanAISettings({}), familyOf);
    expect(open.map((r) => [r.id, r.family, r.on, r.source])).toEqual([['claude-sonnet-5-5', 'claude', true, 'Orqestra AI'], ['claude-fable-5-2', 'claude', true, 'Orqestra AI · Keeps requests 30 days']]);
    const ruled = modelChoices([], listed, cleanAISettings({ noRetention: true }), familyOf);
    expect(ruled.find((r) => r.id === 'claude-fable-5-2')).toMatchObject({ on: false, blocked: true });
    expect(ruled.find((r) => r.id === 'claude-sonnet-5-5')).toMatchObject({ on: true });
    expect(modelLabel('claude-fable-5-2')).toBe('Claude Fable 5.2');
  });
});

describe('plans and subscription (Stripe test mode)', () => {
  const plans = [
    { id: 'free', name: 'Free', monthlyMicros: 1_000_000, priceMonthCents: 0, priceYearCents: 0, currency: 'usd', checkout: false },
    { id: 'pro', name: 'Pro', monthlyMicros: 20_000_000, priceMonthCents: 2000, priceYearCents: 20000, currency: 'usd', checkout: true },
    { id: 'max', name: 'Max', monthlyMicros: 100_000_000, priceMonthCents: 10000, priceYearCents: null, currency: 'usd', checkout: false },
  ];
  it('offers Upgrade without a subscription, and the portal with one', () => {
    const free = planOffers({ plan: 'free', plans, subscription: null });
    expect(free.map((p) => [p.id, p.action, p.label, p.price, p.primary])).toEqual([['free', null, 'Current plan', '$0', false], ['pro', 'checkout', 'Upgrade to Pro', '$20', true], ['max', null, 'Not available yet', '$100', false]]);
    expect(free[1]).toMatchObject({ credits: '$20 AI credits a month', per: 'per month', saving: null });
    expect(planOffers({ plan: 'free', plans: [{ ...plans[1], monthlyMicros: 1_500_000 }] })[0].credits).toBe('$1.50 AI credits a month');
    // A year: its price, and what it saves against twelve months. Without a yearly price there is nothing to save.
    const yearly = planOffers({ plan: 'free', plans }, 'year');
    expect(yearly[1]).toMatchObject({ price: '$200', per: 'per year', saving: 'Save $40 a year' });
    expect(yearly[2]).toMatchObject({ price: null, saving: null });
    // With a subscription every change goes through Stripe's portal: a bigger plan is an upgrade, a smaller one a switch.
    const pro = planOffers({ plan: 'pro', plans, subscription: { plan: 'pro', status: 'active' } });
    expect(pro.map((p) => [p.id, p.action, p.label, p.primary])).toEqual([['free', 'portal', 'Switch to Free', false], ['pro', null, 'Current plan', false], ['max', 'portal', 'Upgrade to Max', true]]);
    expect(planOffers(null)).toEqual([]);
  });
  it('lets the used-up card offer an upgrade only when a plan can be bought, and says when free credits fill up', () => {
    // Payments off (no plans from the server, as now): no upgrade; the free plan fills up on the first of next month.
    expect(creditsOffer({ plan: 'free', plans: [], periodStart: '2026-12-01T00:00:00+00:00' })).toEqual({ upgrade: false, refill: Date.UTC(2027, 0, 1) });
    expect(creditsOffer({ plan: 'free', plans: plans.map((p) => ({ ...p, checkout: false })), periodStart: '2026-12-01' }).upgrade).toBe(false);
    expect(creditsOffer({ plan: 'free', plans, periodStart: '2026-12-01' }).upgrade).toBe(true);
    // A paid plan renews with its subscription: managing it is an offer, but no day is promised.
    expect(creditsOffer({ plan: 'pro', plans, subscription: { plan: 'pro', status: 'active' }, periodStart: '2026-12-11' })).toEqual({ upgrade: true, refill: null });
    expect(creditsOffer({ plan: 'free', plans: [], periodStart: '' })).toEqual({ upgrade: false, refill: null });
    expect(creditsOffer(null)).toEqual({ upgrade: false, refill: null });
  });
  it('puts the day in place of "next month", and leaves other text as it is', () => {
    const refill = Date.UTC(2027, 0, 1);
    // The day is the person's own: January 1 in Europe, December 31 west of UTC.
    expect(withRefillDay('Your Orqestra AI for this month is used up. It fills up again next month.', refill)).toMatch(/^Your Orqestra AI for this month is used up\. It fills up again on (January 1|December 31)\.$/);
    expect(withRefillDay('Free Orqestra AI is used up for this month, for all free accounts together. It fills up again next month.', refill)).toMatch(/together\. It fills up again on (January 1|December 31)\.$/);
    expect(withRefillDay('Your Orqestra AI for this month is used up. It fills up again next month.', null)).toBe('Your Orqestra AI for this month is used up. It fills up again next month.');
    expect(withRefillDay('This project\'s shared AI budget is used up for this month. The team owner can raise it.', refill)).toBe('This project\'s shared AI budget is used up for this month. The team owner can raise it.');
  });
});

describe('freeHoldNote', () => {
  it('explains held Free credits in plain words and stays quiet otherwise', async () => {
    const { freeHoldNote } = await import('./ai-settings.mjs');
    expect(freeHoldNote({ plan: 'free', freeHold: 'unconfirmed' }).text).toMatch(/Confirm your email/);
    expect(freeHoldNote({ plan: 'free', freeHold: 'something_new' }).text).toMatch(/paused/);
    expect(freeHoldNote({ plan: 'pro', freeHold: 'duplicate' })).toBeNull();
    expect(freeHoldNote({ plan: 'free', freeHold: null })).toBeNull();
    expect(freeHoldNote(null)).toBeNull();
  });
});

describe('model names where usage and backups are listed', () => {
  // "gpt-6.2-sol" reads "GPT-6.2 Sol", as in the chat's model menu and under a reply.
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  it('names the models in Plan and usage, for customers and in Dev, without the raw company id', () => {
    const page = read('./AddAI.jsx');
    expect(page).toContain('aria-label="Actual AI usage by model">{usage.rows.map((r) => (');
    expect(page).toContain('<span>{r.name}</span><em>{r.charged}</em>');
    expect(read('./plan-page.mjs')).toContain('name: modelLabel(m.model) || m.model,');
    expect(page).toContain('aria-label="Orqestra AI per model">{v.credits.models.map((m) => <li key={m.model}><span>{modelLabel(m.model) || m.model}</span>');
    expect(page).not.toContain("{m.provider ? `${m.provider} · ` : ''}");
  });
  it('names the model of each backup agent', () => {
    expect(read('./BackupAgents.jsx')).toContain('<small>{b.toolName} · {modelLabel(b.model) || b.model}</small>');
  });
});

describe('the models switched off under Settings → AI reach the chat and the team', () => {
  const statuses = [{ provider: 'claude', models: [{ id: 'sonnet' }, { id: 'haiku' }] }, { provider: 'codex', models: [{ id: 'gpt-a' }, { id: 'gpt-b' }] }];
  const settings = { off: ['codex'], offModels: ['haiku'] };
  it('adds them to what the project switched off itself', () => {
    expect(modelsOffWith({ claude: ['sonnet'] }, settings, statuses)).toEqual({ claude: ['sonnet', 'haiku'] });
  });
  it('a tool switched off for teams has every model off in a team run, and stays usable in the chat', () => {
    expect(modelsOffWith({}, settings, statuses, { team: true })).toEqual({ claude: ['haiku'], codex: ['gpt-a', 'gpt-b'] });
    expect(modelsOffWith({}, settings, statuses)).toEqual({ claude: ['haiku'] });
  });
  it('sends nothing when nothing is off', () => {
    expect(modelsOffWith(undefined, { off: [], offModels: [] }, statuses, { team: true })).toEqual({});
  });
  it('the app sends this list with the chat and with every team request', () => {
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain('const modelsOffFor=pid=>modelsOffWith(projects.find(p=>p.id===pid)?.modelsOff,aiSettings,chatProviders,{team:true});');
    expect(app).toContain('...(Object.keys(chatModelsOff).length?{modelsOff:chatModelsOff}:{})');
  });
});

describe('a tool whose every real model is off', () => {
  it('leaves the team and the tree, although it also lists "default"', () => {
    const statuses = [{ provider: 'claude', models: [{ id: 'default' }, { id: 'sonnet' }, { id: 'haiku' }] }, { provider: 'gemini', models: [{ id: 'default' }] }];
    expect(forTeam(statuses, { off: [], offModels: ['sonnet', 'haiku'] }).map((s) => s.provider)).toEqual(['gemini']);
  });
});
