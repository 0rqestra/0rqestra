// The project tree (docs/project-view-plan.md): the Row view as the project's living tree. Everything is a box:
//
//   people          every member of the project, with presence or what they do now
//   Orqestra        the conductor; no AI model is a permanent Manager. It thinks and plans in its own box (no model
//                   box) until it hands out the work
//   AI families     twelve fixed boxes in a fixed order, connected or not
//   work            one box per model or agent that really works now; a sub-agent hangs from the agent that started it
//   products        one box per product, under the box that made it
//   GitHub          one box per repository the project publishes to: created, committed, waiting for a yes, PR open
//
// Built only from real records (rule 4): the chat's replies and their `working` event, team runs (outputs, tasks,
// reviews), plans being written, the Tool Engine's agents when a reply records them, teammates' agents from Live
// Sync, the project's products, and the Lead. Nothing is simulated. Finished work folds into the family's history.
//
// This module is pure: projectTree() builds the model, treeLayout() places it. Positions depend only on what is
// shown, in a stable order, so nothing jumps while work changes.
import { modelLabel, vendorOf } from './reply-facts.mjs';
import { parseQuestion, progressPercent, progressText } from './live-chat.mjs';

// The twelve families, in their fixed order: id, name, and the company (vendor) behind each.
export const FAMILIES = [
  { id: 'claude', name: 'Claude', vendor: 'anthropic' },
  { id: 'openai', name: 'OpenAI', vendor: 'openai' },
  { id: 'gemini', name: 'Gemini', vendor: 'google' },
  { id: 'deepseek', name: 'DeepSeek', vendor: 'deepseek' },
  { id: 'kimi', name: 'Kimi', vendor: 'moonshot' },
  { id: 'mistral', name: 'Mistral', vendor: 'mistral' },
  { id: 'grok', name: 'Grok', vendor: 'xai' },
  { id: 'qwen', name: 'Qwen', vendor: 'alibaba' },
  { id: 'llama', name: 'Llama', vendor: 'meta' },
  { id: 'copilot', name: 'Copilot', vendor: 'github' },
  { id: 'perplexity', name: 'Perplexity', vendor: 'perplexity' },
  { id: 'cohere', name: 'Cohere', vendor: 'cohere' },
  // Open models served for Orqestra AI by Cloudflare, Groq or OpenRouter's free router whose maker has no family above
  // (GLM, Nemotron, whatever the free router picks). Shown only while connected or working, so it is never noise.
  { id: 'open', name: 'Open models', vendor: 'open', optional: true },
];
const BY_VENDOR = Object.fromEntries(FAMILIES.map((f) => [f.vendor, f.id]));

const usable = (model) => typeof model === 'string' && model && model !== 'auto' && model !== 'default';

// The company behind a model or tool, also for the families reply-facts does not name.
export function vendorFor(model, provider) {
  const v = vendorOf(usable(model) ? model : null, provider);
  if (v) return v;
  const m = String(model || '').toLowerCase();
  if (/^(sonar|pplx|perplexity)/.test(m)) return 'perplexity';
  if (/^(command|c4ai|aya|cohere)/.test(m)) return 'cohere';
  if (/^(copilot|github)/.test(m)) return 'github';
  const p = String(provider || '').toLowerCase();
  if (BY_VENDOR[p]) return p;
  return { perplexity: 'perplexity', cohere: 'cohere', github: 'github', antigravity: 'google', agy: 'google' }[p] || null;
}
export const familyOf = (model, provider) => BY_VENDOR[vendorFor(model, provider)] || null;

// The customer app (Orqestra) always shows nine boxes (Philip, 24 Dec 2026). On top are the five core families that
// Auto uses. Below them are four that a person can choose to try or compare: Mistral, Grok, Llama, and GLM by Z.ai, the
// open model Orqestra AI runs for free on Cloudflare. They show dimmed until connected, so the rows keep their shape.
// OpenRouter's free router, Qwen, Cohere, Perplexity and Copilot get a box at the end of the lower row only while they
// are connected or working. Every box names the real AI and carries its own logo.
export const CUSTOMER_FAMILIES = [
  ...['claude', 'openai', 'gemini', 'deepseek', 'kimi', 'mistral', 'grok', 'llama'].map((id) => FAMILIES.find((f) => f.id === id)),
  { id: 'glm', name: 'GLM', vendor: 'zai' },
  { id: 'openrouter', name: 'OpenRouter', vendor: 'openrouter', optional: true },
  ...['qwen', 'cohere', 'perplexity', 'copilot'].map((id) => ({ ...FAMILIES.find((f) => f.id === id), optional: true })),
];
// How many boxes the customer app's top row holds: the core five.
export const CORE_ROW = 5;
export const familiesFor = (customer) => (customer ? CUSTOMER_FAMILIES : FAMILIES);
// The family a model, a tool or an Add AI company belongs to. The customer app names the open models Orqestra AI runs
// by what they are: GLM by Z.ai, and OpenRouter's free router. Orqestra AI itself (a tool with no model named) is none.
export function familyFor(model, provider, customer = false) {
  if (!customer) return familyOf(model, provider);
  const m = usable(model) ? String(model).toLowerCase() : '';
  if (/(^|[-/])glm/.test(m)) return 'glm';
  if (/^openrouter-/.test(m)) return 'openrouter';
  const v = vendorFor(model, provider);
  return CUSTOMER_FAMILIES.find((f) => f.vendor === v)?.id || null;
}

// How many finished jobs a family's history list (and a product's history) shows; the counter still says how many there were.
export const HISTORY_SHOWN = 8;
const BUSY_TASK = new Set(['working', 'reviewing', 'waiting_context']);
const ACTIVE_AGENT = new Set(['working', 'reviewing']);
// What Orqestra's box says while it thinks, weakest phase first: the strongest one going on names it.
const PHASES = ['think', 'search', 'check', 'plan'];
const PHASE_LINE = { think: 'Thinking', search: 'Searching the web', check: 'Checking the details', plan: 'Planning the work' };
// The title Live Sync gives a teammate's reply while it writes a plan (PLAN_TITLE, main/teams/live-work.ts).
export const LIVE_PLAN_TITLE = 'Writing a plan';
// The title of a teammate's reply that ended with a question for them (ASK_TITLE, live-work.ts): sent as "blocked".
export const LIVE_ASK_TITLE = 'Waiting for an answer';

// What a working agent is doing right now, in a few words, for its box in the tree (like a status line): read from
// what it has written so far (its answer opens a block per file it writes, prompts.ts) and from the provider's own
// signs of life while nothing is written yet (run.slow). Never a guess beyond those.
const OPEN_FILE = /<orqestra-(file|edit) path="([^"]{1,200})">/g;
const fileName = (path) => String(path).split(/[\\/]/).filter(Boolean).pop() || String(path);
export function agentDoing({ text = '', review = false, slow = null, waitingContext = false } = {}) {
  if (waitingContext) return 'Waiting for files';
  if (slow?.checking) return 'Quiet, checking on it';
  const t = typeof text === 'string' ? text : '';
  if (review) return t.includes('<orqestra-review>') ? 'Writing its verdict' : t.trim() ? 'Checking the work' : 'Reading the work';
  let last = null;
  for (const m of t.matchAll(OPEN_FILE)) last = m;
  if (last) {
    const open = !t.slice(last.index).includes(`</orqestra-${last[1]}>`);
    if (open) return `${last[1] === 'edit' ? 'Editing' : 'Writing'} ${fileName(last[2])}`;
    return 'Finishing up';
  }
  if (/<\/orqestra-(file|edit)>/.test(t)) return 'Finishing up';
  if (t.trim()) return t.length >= 5000 ? 'Writing code' : 'Writing its answer';
  if (slow?.activity === 'tool') return 'Exploring the code';
  if (slow?.activity === 'thinking') return 'Thinking it through';
  return 'Reading the task';
}

// The model's name on its box, without the family's name (the logo says it): "Sonnet 5.5", "GPT-6.2 Sol".
export const shortName = (model, fallback) => (modelLabel(model) || fallback || 'AI').replace(/^(Claude|Gemini)\s+(?=\S)/, '').replace(/^(\d[\d.]*)\s+(\D.*)$/, '$2 $1');
const productFiles = (t) => [...(t.deliverables || []), ...(t.files || []).map((f) => f.path)];
const inProduct = (file, p) => (p.files || []).includes(file) || (p.folder && p.folder !== '' && String(file).startsWith(`${p.folder}/`));

// The model behind the tree. people: [{ id, name, you, presence, line, avatarId }] (already resolved by the caller,
// see peopleFor). products: the project's placed products (App.jsx placedProducts). partners: teammates' agents
// from Live Sync ([{ userId, agentId, agentName, model?, provider?, status, title }]).
export function projectTree({ tools = [], catalog = [], messages = [], graph = null, lead = null, people = [], products = [], partners = [], now = Date.now(), customer = false } = {}) {
  const list = familiesFor(customer);
  // A model the families do not know, from one of your own connections, goes by the connection's company (a fine-tuned
  // model on an xAI key is still Grok). Your own server's models, whoever made them, are open models.
  const byConnection = new Map((tools || []).filter((t) => t?.connection?.vendor).map((t) => [t.provider, t.connection.vendor === 'custom' ? 'open' : t.connection.vendor]));
  const famOf = (model, provider) => familyFor(model, provider, customer) || (byConnection.has(provider) ? list.find((f) => f.vendor === byConnection.get(provider))?.id || null : null);
  // Which families are connected: any tool, or any model a tool offers, from that company.
  const connected = new Set();
  // The models each family offers here, by short name, for its details ("Sonnet 5.5, Opus 5.5").
  const offered = new Map();
  for (const t of tools || []) {
    const models = (t.models || []).filter((m) => usable(m?.id));
    if (models.length) for (const m of models) {
      const f = famOf(m.id, t.provider);
      if (!f) continue;
      connected.add(f);
      const names = offered.get(f) || [];
      const name = shortName(m.id);
      if (!names.includes(name)) offered.set(f, [...names, name]);
    }
    else { const f = famOf(null, t.provider); if (f) connected.add(f); }
  }
  const available = new Set();
  for (const v of Array.isArray(catalog) ? catalog : []) { const f = v && famOf(null, v.id); if (f && (v.methods || []).some((m) => m?.supported)) available.add(f); }

  const work = [];
  const add = (w) => { if (w.family && !work.some((x) => x.id === w.id)) work.push(w); };
  const isLead = (model, provider) => Boolean(lead?.model && usable(model) && lead.model === model && (!lead.provider || !provider || lead.provider === provider));

  // Team runs: one box per agent's attempt at a task (work or review), busy while the run works on it.
  const runs = (messages || []).filter((m) => m.kind === 'team' && m.run);
  const nodeName = (agentId) => {
    const n = (graph?.nodes || []).find((x) => x.id === agentId);
    return n && typeof n.name === 'string' && n.name ? n.name.slice(0, 48) : null;
  };
  runs.forEach((m, r) => {
    const run = m.run;
    const tasks = run.tasks || [];
    for (const o of run.outputs || []) {
      const task = tasks.find((t) => t.id === o.taskId);
      const review = o.kind === 'review';
      const active = run.status === 'running' && !o.done && task && BUSY_TASK.has(task.status);
      const slow = (run.slow || []).find((x) => x.taskId === o.taskId && x.kind === (review ? 'review' : 'work')) || null;
      add({
        id: `run:${m.id || r}:${o.taskId}:${o.kind}:${o.agentId}:${o.attempt || 1}`, family: famOf(o.model, o.tool), model: o.model || null, provider: o.tool || null,
        name: shortName(o.model, o.tool), task: task?.title || null, taskId: o.taskId, runKey: m.id || String(r), agentId: o.agentId, agentName: nodeName(o.agentId),
        state: active ? (review ? 'review' : 'work') : 'past', failed: Boolean(o.failed), since: o.startedAt || o.at || 0, at: o.at || o.startedAt || 0,
        line: active ? (review ? `Reviews ${task?.title || 'a task'}` : task?.title || 'Working') : `${review ? 'Reviewed' : 'Worked on'} ${task?.title || 'a task'}${o.failed ? ' (failed)' : ''}`,
        doing: active ? agentDoing({ text: o.text, review, slow, waitingContext: task.status === 'waiting_context' }) : null,
        parent: null, lead: false, source: 'run', kind: review ? 'review' : 'work',
      });
    }
  });

  // Orqestra thinks: everything before it hands out work is its own, with no box and no model named (which model it
  // thinks with is its own choice, main/orchestrator.ts): its reply to you (judging the request, searching, answering,
  // writing the plan), a plan the Planner makes, and the check of a new plan against the team's work in a shared
  // project. The work it hands out shows as usual once the run starts. The strongest phase going on names it.
  let ownPhase = null;
  const think = (p) => { if (PHASES.indexOf(p) > PHASES.indexOf(ownPhase)) ownPhase = p; };
  for (const m of messages || []) if (m.planning?.status === 'running' || (m.kind === 'assistant' && m.coordination?.checking && !m.planStarted)) think('plan');

  // Chat replies: Orqestra's own reply now (it thinks, above), and the models that answered before (the reply's calls,
  // in the families' history). When a reply records the Tool Engine's agents (m.agents), each agent is its own box,
  // under the agent that started it.
  for (const m of messages || []) {
    if (m.kind !== 'assistant') continue;
    const streaming = m.status === 'streaming';
    const agents = Array.isArray(m.agents) ? m.agents : [];
    if (agents.length) {
      for (const a of agents) {
        if (!a || typeof a.id !== 'string') continue;
        const active = streaming && ACTIVE_AGENT.has(a.status);
        const what = a.task || a.summary || a.role || null;
        add({
          id: `agent:${m.id}:${a.id}`, family: famOf(a.model, a.provider), model: a.model || null, provider: a.provider || null, name: shortName(a.model, a.name),
          agentName: a.name || null, task: what, state: active ? (a.kind === 'reviewer' || a.kind === 'review' || a.status === 'reviewing' ? 'review' : 'work') : 'past', failed: a.status === 'failed',
          since: a.startedAt || m.startedAt || 0, at: a.at || a.startedAt || m.startedAt || 0,
          line: active ? (what || 'Working') : `${a.status === 'done' ? 'Done' : a.status === 'failed' ? 'Failed' : 'Stopped'}${what ? ` · ${what}` : ''}`,
          parent: typeof a.parentId === 'string' && a.parentId ? `agent:${m.id}:${a.parentId}` : null, lead: a.lead === true || a.name === 'Lead', source: 'engine',
        });
      }
      continue;
    }
    if (streaming) {
      const a = m.working?.activity;
      think(a === 'planning' ? 'plan' : a === 'searching' ? 'search' : a === 'details' ? 'check' : 'think');
      continue;
    }
    (m.calls || []).forEach((c, i) => {
      add({ id: `chat:${m.id}:${i}`, family: famOf(c.model, c.provider), model: usable(c.model) ? c.model : null, provider: c.provider, name: shortName(c.model, c.provider), task: c.purpose === 'plan' ? 'A plan' : 'A reply', state: 'past', since: m.startedAt || 0, at: m.startedAt || 0, line: c.purpose === 'plan' ? 'Wrote a plan in the chat' : 'Answered in the chat', parent: null, lead: false, source: 'chat' });
    });
  }

  // Teammates' agents: a box when Live Sync says which model works (and so which family); otherwise only the
  // person's line says what they do. A teammate's own talk with Orqestra (Live Sync's Manager reply,
  // main/teams/live-work.ts) is Orqestra thinking for them, as for you: no box, and their light runs to Orqestra.
  const partnerLine = {};
  const theirPhase = new Map();
  const theyAsked = new Set();
  for (const a of partners || []) {
    // Orqestra asked them something in their chat and waits for their answer (never the question itself).
    if (a?.agentId === 'manager' && a.status === 'blocked' && a.title === LIVE_ASK_TITLE) { theyAsked.add(a.userId); continue; }
    if (!a || !ACTIVE_AGENT.has(a.status) && a.status !== 'waiting_context') continue;
    if (a.agentId === 'manager') {
      const planningNow = a.title === LIVE_PLAN_TITLE;
      if (planningNow || !theirPhase.has(a.userId)) theirPhase.set(a.userId, planningNow ? 'plan' : 'think');
      partnerLine[a.userId] ||= planningNow ? 'Planning with Orqestra' : 'Working with Orqestra';
      continue;
    }
    const family = famOf(a.model, a.provider) || (list.some((f) => f.id === a.family) ? a.family : null);
    partnerLine[a.userId] ||= `Working · ${a.title || a.agentName || 'a task'}`;
    if (!family) continue;
    add({ id: `partner:${a.userId}:${a.agentId}`, family, model: a.model || null, provider: a.provider || null, name: shortName(a.model, a.agentName), agentName: a.agentName || null, task: a.title || null, state: a.status === 'reviewing' ? 'review' : 'work', since: Date.parse(a.sentAt || '') || 0, at: Date.parse(a.sentAt || '') || 0, line: a.title || 'Working', parent: a.parentId ? `partner:${a.userId}:${a.parentId}` : null, lead: false, source: 'partner', userId: a.userId });
  }

  // A parent that is not shown (it finished before the reply recorded it) leaves its sub-agent under the family.
  for (const w of work) if (w.parent && !work.some((x) => x.id === w.parent)) w.parent = null;
  // Work by one model leads now: the latest active box of the Lead's model carries the mark (once).
  if (!work.some((w) => w.state !== 'past' && w.lead)) {
    const l = [...work].reverse().find((w) => w.state !== 'past' && isLead(w.model, w.provider));
    if (l) l.lead = true;
  }

  const active = work.filter((w) => w.state !== 'past');
  const past = work.filter((w) => w.state === 'past').sort((a, b) => (b.at || 0) - (a.at || 0));

  // Only the AIs the person has switched on (connected, after Settings → AI), plus any that is working right now. With
  // none switched on, every family shows dimmed, so the tree still says what can be connected. The customer app always
  // shows its ten, dimmed until connected, and the others while connected or working.
  const shownFamily = (f) => connected.has(f.id) || active.some((w) => w.family === f.id);
  const familyList = customer ? list.filter((f) => !f.optional || shownFamily(f)) : list.some(shownFamily) ? list.filter(shownFamily) : list.filter((f) => !f.optional);
  const families = familyList.map((f) => {
    const mine = active.filter((w) => w.family === f.id);
    const earlier = past.filter((w) => w.family === f.id);
    const leadHere = lead?.model && famOf(lead.model, lead.provider) === f.id;
    const on = connected.has(f.id) || mine.length > 0;
    return {
      ...f, connected: on, available: available.has(f.id), working: mine.length, earlier: earlier.length, models: offered.get(f.id) || [],
      // Finished work never takes a place in the tree (it would crowd and cover the active boxes): it is a list in the
      // family's details, newest first.
      history: earlier.slice(0, HISTORY_SHOWN).map((w) => ({ id: w.id, name: w.name, task: w.task, line: w.line, at: w.at || 0, failed: Boolean(w.failed), agentName: w.agentName || null })),
      line: !on ? 'Not connected' : mine.length ? `${mine.length} working` : leadHere ? `Lead · ${shortName(lead.model)}` : 'Connected',
    };
  });

  // What is shown: only active work. Finished work is in the families' history lists.
  const shown = [...active];
  const shownIds = new Set(shown.map((w) => w.id));

  // Products: who made each one, who built on it, who reviewed it, from the run tasks that wrote its files.
  const productBoxes = (products || []).map((p) => {
    const makers = [];
    const reviewers = [];
    for (const m of runs) {
      for (const t of m.run.tasks || []) {
        const named = t.product && (p.plannedIds || []).includes(t.product);
        if (!named && !productFiles(t).some((file) => inProduct(file, p))) continue;
        for (const w of work.filter((x) => x.source === 'run' && x.runKey === (m.id || String(runs.indexOf(m))) && x.taskId === t.id)) {
          (w.kind === 'review' ? reviewers : makers).push(w);
        }
      }
    }
    // Who made it: the one that started first (since), never the one that wrote last (at moves with every streamed
    // word, and the product would jump between its builders' columns while they take turns).
    makers.sort((a, b) => (a.since || 0) - (b.since || 0) || a.id.localeCompare(b.id));
    const maker = makers.find((w) => !w.failed) || makers[0] || null;
    const builders = makers.filter((w) => w !== maker && !w.failed);
    const visible = (w) => w && shownIds.has(w.id);
    const kind = p.kind === 'document' ? 'Document' : p.kind === 'app' ? 'App' : 'Website';
    const appStopped = p.kind === 'app' && p.app?.status?.state !== 'running';
    const state = p.building ? progressText(p.progress) || 'Building' : p.planned ? 'Planned' : appStopped ? 'Not running' : 'Ready';
    // How far it has come while it is built: the share of its tasks that are done (productProgress), shown on its picture.
    const percent = p.building ? progressPercent(p.progress) : null;
    const contributors = [maker, ...builders].filter(Boolean);
    // The product's history, newest first: who made it, built on it and reviewed it, from the runs (nothing invented).
    const who = (w) => (w.agentName && w.agentName !== w.name ? `${w.name} (${w.agentName})` : w.name);
    const history = [...makers.map((w) => ({ w, what: w === maker ? 'Made it' : w.failed ? 'Tried to build on it (failed)' : 'Built on it' })), ...reviewers.map((w) => ({ w, what: w.failed ? 'Review failed' : 'Reviewed it' }))]
      .sort((x, y) => (y.w.at || 0) - (x.w.at || 0))
      .slice(0, HISTORY_SHOWN)
      .map(({ w, what }) => ({ at: w.at || 0, who: who(w), what, id: w.id }));
    const madeIn = contributors.map((w) => w.name).filter((n, i, all) => all.indexOf(n) === i);
    return {
      id: `prod:${p.id}`, productId: p.id, name: p.name || p.entry || 'Product', kind, state, line: p.building ? progressText(p.progress, { short: true }) || state : `${kind} · ${state}`, building: Boolean(p.building),
      thumb: thumbSource(p), percent,
      maker: maker?.id || null, makerShown: visible(maker), family: maker?.family || null,
      builtBy: builders.filter(visible).map((w) => w.id), reviewedBy: reviewers.filter(visible).map((w) => w.id),
      facts: { madeBy: maker ? [maker.name] : [], builtBy: madeIn.filter((n) => n !== maker?.name), reviewedBy: reviewers.map((w) => w.name).filter((n, i, all) => all.indexOf(n) === i), updatedAt: p.updatedAt || 0, history, changes: makers.length + reviewers.length },
    };
  });

  const working = active.length;
  const replying = (messages || []).some((m) => m.kind === 'assistant' && m.status === 'streaming');
  const running = runs.some((m) => m.run.status === 'running');
  // A run that has started and given no task to a model yet: the moment between the plan and the work.
  const handing = runs.some((m) => m.run.status === 'running' && !(m.run.outputs || []).length && (m.run.tasks || []).every((t) => t.status === 'waiting' || t.status === 'queued'));
  const teamPhase = [...theirPhase.values()].reduce((best, p) => (PHASES.indexOf(p) > PHASES.indexOf(best) ? p : best), null);
  // Orqestra waits for an answer: its newest reply to you ends with a question card you have not answered, or a
  // specialist's question card is open while its run works; or a teammate's reply asked them, while they are here.
  const lastTalk = [...(messages || [])].reverse().find((m) => m.kind === 'user' || m.kind === 'assistant');
  const askedYou = (lastTalk?.kind === 'assistant' && lastTalk.status === 'done' && !lastTalk.answered && Boolean(parseQuestion(lastTalk.text).question))
    || (messages || []).some((m) => m.kind === 'agentQuestion' && !m.answered && m.status !== 'answered' && runs.some((r) => r.run.id === m.runId && r.run.status === 'running'));
  const you = (people || []).find((p) => p.you) || null;
  const askedThem = (people || []).filter((p) => !p.you && theyAsked.has(p.id) && (p.presence === 'online' || p.presence === 'away'));
  const waitingFor = [...(askedYou && you ? [you.id] : []), ...askedThem.map((p) => p.id)];
  const waitLine = askedYou ? 'Waiting for your answer' : askedThem.length > 1 ? 'Waiting for answers' : askedThem.length ? `Waiting for ${askedThem[0].name}` : null;
  // When the newest reply started: the person's message reached Orqestra then (a light runs from person to Orqestra).
  const askedAt = Math.max(0, ...(messages || []).filter((m) => m.kind === 'assistant' && m.status === 'streaming').map((m) => m.startedAt || 0));
  const orq = {
    busy: working > 0 || replying || running || Boolean(ownPhase || teamPhase), askedAt,
    // Orqestra thinks, for you or for a teammate (thinkingFor: their user ids, whose light runs to Orqestra).
    thinking: Boolean(ownPhase || teamPhase), thinkingFor: [...theirPhase.keys()],
    // Whether this person's own work runs (a teammate's work keeps Orqestra busy too, but runs no light from you).
    mine: active.some((w) => w.source !== 'partner') || replying || running || Boolean(ownPhase),
    // Whom it waits for: the people's box ids (an answer to its question, see above).
    waiting: waitingFor.length > 0, waitingFor: waitingFor.map((id) => `person:${id}`),
    // What it thinks about for you comes first; "Ready" only when there is an AI to give work to (with none connected,
    // it says so), also one whose model belongs to no family here (a custom endpoint's own model).
    line: ownPhase ? PHASE_LINE[ownPhase] : working > 1 ? `${working} models working` : working === 1 ? `${active[0].name} working` : teamPhase ? PHASE_LINE[teamPhase]
      : handing ? 'Handing out the work' : running ? 'Conducting the team' : replying ? 'Conducting' : waitLine || (families.some((f) => f.connected) || (tools || []).length ? 'Ready' : 'No AI connected'),
  };

  const peopleBoxes = (people || []).map((p) => {
    const asked = waitingFor.includes(p.id);
    return { ...p, id: `person:${p.id}`, personId: p.id, line: asked ? (p.you ? 'Orqestra asks you' : 'Answering Orqestra') : partnerLine[p.id] || p.line, ...(asked ? { asked: true } : {}) };
  });
  return { people: peopleBoxes, orq, families, allFamilies: list.filter((f) => !f.optional).map((f) => f.id), firstRow: customer ? CORE_ROW : null, customer: Boolean(customer), work: shown, products: productBoxes, github: githubBoxes(messages, runs), counts: { working, earlier: past.length }, now };
}

// Whether two inputs of the tree hold the same data. The app works the tools, people and products out again on every
// render (also for every word of a reply), so they arrive as new lists with the same content.
export function sameData(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.hasOwn(b, k) && sameData(a[k], b[k]));
}

// Whether the tree reads the same from both lists of messages. A reply that is being written changes only its text, and
// the tree only asks whether a reply has text yet: a new word keeps the earlier list, so the tree, its layout and its
// lights are not worked out again for every word.
export function sameForTree(prev, next) {
  if (prev === next) return true;
  if (!Array.isArray(prev) || !Array.isArray(next) || prev.length !== next.length) return false;
  for (let i = 0; i < next.length; i++) {
    const a = prev[i], b = next[i];
    if (a === b) continue;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const keys = Object.keys(b);
    if (keys.length !== Object.keys(a).length) return false;
    for (const k of keys) if (a[k] !== b[k] && !(k === 'text' && Object.hasOwn(a, k) && Boolean(a.text) === Boolean(b.text))) return false;
  }
  return true;
}

// GitHub, from what really happened (the chat's repository card, and each run's github event from the broker): one box
// per repository with its newest state, its history, and the run it came from (the line is drawn from that run's work).
const GITHUB_LINE = { created: 'Private repository created', committed: 'Committed on a work branch', ask: 'Waiting for your yes', pr: 'Pull request open', refused: 'Not sent · see the chat' };
export function githubBoxes(messages = [], runs = (messages || []).filter((m) => m.kind === 'team' && m.run)) {
  const byRepo = new Map();
  const note = (repo, e) => {
    if (typeof repo !== 'string' || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return;
    const key = repo.toLowerCase();
    const box = byRepo.get(key) || { id: `gh:${key}`, repo, name: repo, history: [] };
    box.history.unshift({ ...e, line: GITHUB_LINE[e.state] });
    Object.assign(box, { state: e.state, line: GITHUB_LINE[e.state], branch: e.branch || null, url: e.url || box.url || null, runKey: e.runKey ?? box.runKey ?? null, at: e.at || 0 });
    byRepo.set(key, box);
  };
  for (const m of messages || []) {
    if (m.kind === 'githubRepo' && m.status === 'created') note(m.repo, { state: 'created', url: m.url || null, at: 0, id: m.id });
    if (m.kind === 'team' && m.run?.github?.state) {
      const g = m.run.github;
      note(g.repo, { state: g.state, branch: g.branch || null, url: g.state === 'pr' ? g.url || null : null, runKey: m.id || String(runs.indexOf(m)), at: m.run.endedAt || m.run.startedAt || 0, id: `${m.id}:${g.state}` });
    }
  }
  return [...byRepo.values()].map((b) => ({ ...b, history: b.history.slice(0, 8) }));
}

// The models a family offers, named: the first four, then how many more.
export function modelList(models = []) {
  if (!models.length) return 'Shown as its own box while it works.';
  return models.length > 4 ? `${models.slice(0, 4).join(', ')} and ${models.length - 4} more` : models.join(', ');
}

// The people in the project: the members of the shared project it is linked to (with presence), or only you.
// status(userId) and label(member) come from teams-ui.mjs, so this stays a pure function. selfPresence is what your
// friends see of you in a project that is not shared: online or away, or none when you are not signed in (no dot).
export function peopleFor({ linked = null, selfName = 'You', selfId = null, selfPresence = 'online', status = () => 'online', label = (m) => m.name, busy = false } = {}) {
  const STATUS = { online: 'Online', away: 'Away', offline: 'Offline', connecting: 'Connecting…', reconnecting: 'Reconnecting…', unavailable: 'Status unavailable' };
  // Without a name of your own the box says "You" once, not "You" over "You".
  const named = Boolean(selfName) && selfName !== 'You';
  if (!linked?.team?.members?.length) return [{ id: selfId || 'you', name: named ? selfName : 'You', you: true, presence: selfPresence, line: busy ? 'Working' : named ? 'You' : '', avatarId: selfId }];
  const members = [...linked.team.members].sort((a, b) => (b.isYou ? 1 : 0) - (a.isYou ? 1 : 0));
  return members.map((m) => {
    const presence = status(m.userId);
    return { id: m.userId, name: label(m), you: Boolean(m.isYou), presence, line: m.isYou && busy ? 'Working' : STATUS[presence] || 'Offline', avatarId: m.userId };
  });
}

// ---- layout ------------------------------------------------------------------------------------------------------

// The world: 1440 wide, with the fixed layer on top. COL is one family column; the second row of families is shifted
// half a column, so a branch from the first row drops through the gap in the second and never crosses a box.
export const WORLD = { width: 1440, mid: 720, COL: 196, PEOPLE: 56, ORQ: 152, RAIL: 238, ROW1: 300, ROW2: 372, LANE: 508, STEP: 120, GAP: 30, MIN: 110, MAX: 1330 };
// A product box is taller than the others: it carries a picture of the product (thumbSource).
export const BOX = { person: { w: 168, h: 44 }, orq: { w: 216, h: 52 }, fam: { w: 150, h: 46 }, agent: { w: 184, h: 66 }, prod: { w: 178, h: 108 }, gh: { w: 196, h: 52 } };
const PROD_WRAP = BOX.prod.h + 32;
const SLOT = 196;

// In a narrow panel the families are compact (logo and name), so the whole tree stays readable.
export const COMPACT = { COL: 132, famW: 120 };
// A panel narrower than `below` (a phone): the families stand in pairs on both sides of a trunk from Orqestra (COL
// apart, rows STEP apart from ROW1), and work hangs in the same two columns below them, LANE under the last family row.
// The tree is then as wide as the panel at almost full size and grows downwards. GAP: how far from a row a line turns,
// so in the space between two rows a line leaving the upper family turns near it and a rail to the lower one near that.
export const NARROW_TREE = { below: 560, COL: 196, ROW1: 252, STEP: 76, LANE: 124, GAP: 10 };
// The families of a narrow tree in reading order, two a row; a last family on its own row stands under the trunk.
export function narrowFamilies(ids) {
  const { mid } = WORLD;
  const { COL, ROW1, STEP } = NARROW_TREE;
  return Object.fromEntries(ids.map((id, i) => {
    const alone = i === ids.length - 1 && i % 2 === 0;
    return [id, { x: alone ? mid : mid + (i % 2 ? 1 : -1) * (COL / 2), y: ROW1 + Math.floor(i / 2) * STEP, row: Math.floor(i / 2) }];
  }));
}
// With a thirteenth family (Open models), the first row holds seven and moves half a column left, so the second row
// still sits in its gaps.
export function familyPositions(COL = WORLD.COL, ids = FAMILIES.filter((f) => !f.optional).map((f) => f.id), firstRow = null) {
  const { mid, ROW1, ROW2 } = WORLD;
  if (ids.length === 13) {
    return Object.fromEntries(ids.map((id, i) => {
      const row = i < 7 ? 0 : 1;
      const c = row ? i - 7 : i;
      return [id, { x: row ? mid - 2.5 * COL + c * COL : mid - 3 * COL + c * COL, y: row ? ROW2 : ROW1, row }];
    }));
  }
  // At most six a row, the families shared evenly over the rows (nine: five and four, not six and three), each row
  // centred. A row sits in the gaps of the row above: with one box fewer that is so by centring; with as many, the
  // rows are moved a quarter column apart (twelve families: the same places as always). A line down to the second row
  // then runs between the first row's boxes, never behind one, so no box seems to hang from another.
  const list = ids.filter(Boolean).map((id) => ({ id }));
  // The customer app keeps its core five alone on the top row; everything else is the row below.
  const rows = firstRow && list.length > firstRow ? 2 : Math.ceil(list.length / 6);
  const sizes = firstRow && list.length > firstRow ? [firstRow, list.length - firstRow] : Array.from({ length: rows }, (_, r) => Math.floor(list.length / rows) + (r < list.length % rows ? 1 : 0));
  const out = {};
  let i = 0;
  sizes.forEach((n, row) => {
    const other = sizes[row % 2 ? row - 1 : row + 1];
    const shift = other !== undefined && (other - n) % 2 === 0 ? (row % 2 ? 0.25 : -0.25) * COL : 0;
    for (let c = 0; c < n; c += 1, i += 1) {
      out[list[i].id] = { x: mid + (c - (n - 1) / 2) * COL + shift, y: row % 2 ? ROW2 : ROW1 + Math.floor(row / 2) * 2 * (ROW2 - ROW1), row };
    }
  });
  return out;
}

// Items with a wanted x, placed in order at least `gap` apart, then moved together so their centre stays where they
// wanted to be: boxes centre under their family and push their neighbours aside, never stack.
export function spread(items, gap = SLOT) {
  const out = [...items].sort((a, b) => a.want - b.want || String(a.order).localeCompare(String(b.order)));
  for (let i = 0; i < out.length; i += 1) out[i].x = i ? Math.max(out[i].want, out[i - 1].x + gap) : out[i].want;
  if (out.length) {
    const shift = (out.reduce((s, a) => s + a.want, 0) - out.reduce((s, a) => s + a.x, 0)) / out.length;
    for (const a of out) a.x += shift;
  }
  return out;
}
// A row that would be wider than the families' span wraps into more rows below it (WRAP apart), in the same order:
// the tree grows deeper instead of wider, so 10 to 20 agents stay readable. Returns how many rows it used.
export const WRAP = 88;
export function placeRows(items, lo = WORLD.MIN, hi = WORLD.MAX) {
  const cap = Math.max(1, Math.floor((hi - lo) / SLOT) + 1);
  const ordered = [...items].sort((a, b) => a.want - b.want || String(a.order).localeCompare(String(b.order)));
  if (ordered.length <= cap) {
    clamp(spread(ordered), lo, hi);
    for (const a of ordered) a.row = 0;
    return 1;
  }
  // More than one row: fixed columns across the span, and each box goes to the column nearest the box it hangs from
  // that is least full, so a family's work stacks under it (and spills to the next column) instead of scattering.
  const step = cap > 1 ? (hi - lo) / (cap - 1) : SLOT;
  const cols = Array.from({ length: cap }, (_, i) => ({ x: lo + i * step, h: 0 }));
  for (const a of ordered) {
    let best = cols[0];
    let cost = Infinity;
    for (const c of cols) {
      const k = c.h * SLOT * 1.2 + Math.abs(c.x - (a.anchor ?? a.want));
      if (k < cost) { cost = k; best = c; }
    }
    a.x = best.x;
    a.row = best.h;
    a.step = step;
    best.h += 1;
  }
  return Math.max(...cols.map((c) => c.h));
}

// Keep a row inside the families' span when it fits there, so work never drifts off the edge.
export function clamp(items, lo = WORLD.MIN, hi = WORLD.MAX) {
  if (!items.length) return items;
  const left = Math.min(...items.map((a) => a.x));
  const right = Math.max(...items.map((a) => a.x));
  const d = right - left > hi - lo ? (lo + hi) / 2 - (left + right) / 2 : left < lo ? lo - left : right > hi ? hi - right : 0;
  for (const a of items) a.x += d;
  return items;
}

const half = (kind) => BOX[kind].h / 2;

// Where every box sits and the path of every line, from the model. Lines: rails from Orqestra to the families
// (dashed for families that are not connected), branches to work (violet; gold for a review), sub-agents under their
// parent, products under their maker (gold), built on (gold), reviewed by (gold, dashed), and quiet dotted lines to
// history and to products whose maker has folded away.
export function treeLayout(tree, { compact = false, narrow = false } = {}) {
  const { mid, PEOPLE, ORQ, RAIL, ROW2, LANE, STEP } = WORLD;
  if (narrow) compact = false;
  const fam = narrow ? narrowFamilies(tree.families.map((f) => f.id)) : familyPositions(compact ? COMPACT.COL : WORLD.COL, tree.families.map((f) => f.id), tree.firstRow);
  const box = compact ? { ...BOX, fam: { ...BOX.fam, w: COMPACT.famW } } : BOX;
  // Work spreads over the full width of all the app's families (twelve, or the customer app's ten), however few are
  // shown, so boxes never squeeze together.
  const famXs = [...Object.values(fam), ...Object.values(familyPositions(compact ? COMPACT.COL : WORLD.COL, tree.allFamilies, tree.firstRow))].map((p) => p.x);
  // Work and products stay within the families' outer edges.
  const inset = BOX.agent.w / 2 - box.fam.w / 2;
  // A narrow tree: work in two columns, one under each column of families.
  const lo = narrow ? mid - NARROW_TREE.COL / 2 : Math.min(...famXs) + inset, hi = narrow ? mid + NARROW_TREE.COL / 2 : Math.max(...famXs) - inset;
  const pos = {};
  const kinds = {};
  // Boxes below the first row of a stacked column: their line runs down the gap beside the column and turns in above
  // the box, so it never passes behind the boxes above it (and a box never seems to hang from the one above).
  const via = {};
  const put = (id, kind, x, y) => { pos[id] = { x, y }; kinds[id] = kind; };

  const people = tree.people || [];
  people.forEach((p, i) => put(p.id, 'person', mid + (i - (people.length - 1) / 2) * 200, PEOPLE));
  put('orq', 'orq', mid, ORQ);
  for (const f of tree.families) put(`fam:${f.id}`, 'fam', fam[f.id].x, fam[f.id].y);
  const famBottom = Math.max(...Object.values(fam).map((p) => p.y));
  // How a line leaves a family of a narrow tree, down to `y` under the last family row: straight down when no family
  // stands below it, else through the gap under it (`gap`) and down the outer side of its column (`x`), so it never
  // runs behind another family.
  const slim = narrow ? { exits: {} } : null;
  if (slim) {
    const out = famBottom + BOX.fam.h / 2 + NARROW_TREE.GAP;
    for (const [id, p] of Object.entries(fam)) {
      const under = Object.values(fam).some((q) => q.y > p.y && Math.abs(q.x - p.x) < BOX.fam.w / 2 + 4);
      slim.exits[`fam:${id}`] = under ? { y: out, gap: p.y + BOX.fam.h / 2 + NARROW_TREE.GAP, x: p.x + (p.x < mid ? -1 : 1) * (BOX.fam.w / 2 + 11) } : { y: out };
    }
  }

  // Work in levels: level 0 hangs from its family, level n from its parent at level n-1.
  const byId = Object.fromEntries((tree.work || []).map((w) => [w.id, w]));
  const depth = (w, seen = new Set()) => (w.parent && byId[w.parent] && !seen.has(w.id) ? 1 + depth(byId[w.parent], seen.add(w.id)) : 0);
  const levels = [];
  for (const w of tree.work || []) (levels[depth(w)] ||= []).push(w);
  const lane0 = narrow ? famBottom + NARROW_TREE.LANE : Math.max(LANE, famBottom + 136);
  let y = lane0;
  levels.forEach((list, level) => {
    const groups = new Map();
    // Within a family (or parent), oldest first, so a new box joins at the end and the rest keep their order.
    for (const w of [...list].sort((a, b) => (a.since || 0) - (b.since || 0) || a.id.localeCompare(b.id))) {
      const key = level ? w.parent : `fam:${w.family}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(w);
    }
    const lane = [];
    for (const [key, ws] of groups) {
      const at = pos[key]?.x ?? mid;
      ws.forEach((w, i) => lane.push({ id: w.id, anchor: at, want: at + (i - (ws.length - 1) / 2) * SLOT, order: `${key}:${String(i).padStart(4, '0')}` }));
    }
    const rows = placeRows(lane, lo, hi);
    for (const p of lane) { put(p.id, 'agent', p.x, y + p.row * WRAP); if (p.row > 0) via[p.id] = { up: p.row * WRAP, gutter: (p.step || SLOT) / 2 }; }
    y += (rows - 1) * WRAP + STEP;
  });
  const workBottom = y - STEP;

  // Products under their maker, or under the maker's family when it has folded away.
  const prodY = workBottom + 152;
  const plist = (tree.products || []).map((p, i) => {
    const anchor = p.makerShown ? pos[p.maker] : p.family ? pos[`fam:${p.family}`] : null;
    return { id: p.id, want: anchor ? anchor.x : mid, order: String(i).padStart(4, '0') };
  });
  const prodRows = placeRows(plist, lo, hi);
  for (const p of plist) { put(p.id, 'prod', p.x, prodY + p.row * PROD_WRAP); if (p.row > 0) via[p.id] = { up: p.row * PROD_WRAP, gutter: (p.step || SLOT) / 2 }; }

  // GitHub under the products the run made (else under the run's work), where the team's work goes in the end.
  const runWork = (runKey) => (tree.work || []).filter((w) => w.source === 'run' && w.runKey === runKey && pos[w.id]);
  const runProducts = (runKey) => (tree.products || []).filter((p) => (p.facts?.history || []).some((h) => String(h.id).startsWith(`run:${runKey}:`)) && pos[p.id]);
  const ghY = (plist.length ? prodY + (prodRows - 1) * PROD_WRAP + (BOX.prod.h - BOX.gh.h) / 2 : workBottom) + 152;
  const glist = (tree.github || []).map((g, i) => {
    const from = g.runKey != null ? [...runProducts(g.runKey), ...runWork(g.runKey)][0] : null;
    return { id: g.id, want: from ? pos[from.id].x : mid, order: String(i).padStart(4, '0') };
  });
  placeRows(glist, lo, hi);
  for (const g of glist) put(g.id, 'gh', g.x, ghY + g.row * WRAP);

  // Lines.
  const edges = [];
  const link = (from, to, kind, extra = {}) => {
    const d = pathBetween(from, to, pos, kinds, fam, ROW2, RAIL, via[to], slim);
    if (d) edges.push({ id: `${from}>${to}`, from, to, kind, d, ...extra });
  };
  for (const p of people) link(p.id, 'orq', 'quiet');
  for (const f of tree.families) link('orq', `fam:${f.id}`, f.connected ? 'rail' : 'rail off');
  for (const w of tree.work || []) {
    const from = w.parent && pos[w.parent] ? w.parent : `fam:${w.family}`;
    link(from, w.id, w.state === 'past' ? 'quiet' : w.state === 'review' ? 'link review' : 'link');
  }
  for (const p of tree.products || []) {
    if (p.makerShown) link(p.maker, p.id, 'make');
    else if (p.family && !p.builtBy.length) link(`fam:${p.family}`, p.id, 'quiet');
    for (const b of p.builtBy) link(b, p.id, 'make', { built: true });
    for (const r of p.reviewedBy) link(r, p.id, 'rev');
  }
  for (const g of tree.github || []) {
    if (g.runKey == null) continue;
    const products = runProducts(g.runKey);
    const sources = products.length ? products : runWork(g.runKey).slice(-1);
    for (const s of sources) link(s.id, g.id, g.state === 'pr' ? 'make' : 'quiet');
  }

  // The bounds of everything shown, for Fit.
  const xs = Object.entries(pos).flatMap(([id, p]) => [p.x - box[kinds[id]].w / 2, p.x + box[kinds[id]].w / 2]);
  // A narrow tree is always as wide as its two columns of work, so the camera need not change when work comes and goes.
  if (narrow) xs.push(mid - NARROW_TREE.COL / 2 - BOX.agent.w / 2, mid + NARROW_TREE.COL / 2 + BOX.agent.w / 2);
  const ys = Object.entries(pos).flatMap(([id, p]) => [p.y - half(kinds[id]), p.y + half(kinds[id])]);
  const bounds = { x: Math.min(...xs) - 24, y: Math.min(...ys) - 24, w: Math.max(...xs) - Math.min(...xs) + 48, h: Math.max(...ys) - Math.min(...ys) + 48 };
  return { pos, kinds, edges, bounds, compact, narrow, fam, via, slim };
}

// The same layout with its boxes at other positions (part-way through a move): every line is drawn again from those
// positions, so lines, lights and boxes always meet, also while the tree rearranges itself.
// Two fingers on the tree: the camera that zooms by how far apart the fingers have moved since `start` ({ cam, a, b }
// when the second finger came down), around the point between them, which stays under the fingers as they move, as
// a map or a photo does. a, b: where the fingers are now, in the panel's coordinates.
export function pinchCamera(start, a, b, min = 0.25, max = 2.2) {
  const gap = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) || 1;
  const z = Math.min(max, Math.max(min, start.cam.z * (gap(a, b) / gap(start.a, start.b))));
  const mx = (start.a.x + start.b.x) / 2, my = (start.a.y + start.b.y) / 2;
  const wx = (mx - start.cam.x) / start.cam.z, wy = (my - start.cam.y) / start.cam.z;
  return { z, x: (a.x + b.x) / 2 - wx * z, y: (a.y + b.y) / 2 - wy * z };
}

export function relayout(layout, pos) {
  if (pos === layout.pos) return layout;
  const { ROW2, RAIL } = WORLD;
  return { ...layout, pos, edges: layout.edges.map((e) => ({ ...e, d: pathBetween(e.from, e.to, pos, layout.kinds, layout.fam, ROW2, RAIL, layout.via?.[e.to], layout.slim) ?? e.d })) };
}

// Positions part-way (t from 0 to 1, eased) from where the boxes were to where they go. A new box is at its place
// at once (it fades and grows in there); a box that went is left out.
export const MOVE_MS = 800;
const ease = (t) => 1 - (1 - t) ** 3;
export function between(from, to, t) {
  if (t >= 1 || !from) return to;
  const k = ease(Math.max(0, t));
  const out = {};
  for (const [id, b] of Object.entries(to)) {
    const a = from[id];
    out[id] = a ? { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k } : b;
  }
  return out;
}

// One line's path. Orqestra to a family: an orthogonal rail with rounded corners. A family in the first row drops
// through the gap in the second row before it bends. Everything else: a soft curve down. A narrow tree (slim): the
// rail runs down the trunk and out through the gap above the family's row, and a line from a family first leaves the
// families by its exit (treeLayout).
function pathBetween(a, b, pos, kinds, fam, row2, rail, via = null, slim = null) {
  const pa = pos[a], pb = pos[b];
  if (!pa || !pb) return null;
  const r = 10;
  const ka = kinds[a], kb = kinds[b];
  const f = (n) => Math.round(n * 10) / 10;
  if (ka === 'orq' && kb === 'fam') {
    const y1 = pa.y + half('orq'), top = pb.y - half('fam');
    if (Math.abs(pb.x - pa.x) < 1) return `M ${f(pa.x)} ${f(y1)} V ${f(top)}`;
    const s = Math.sign(pb.x - pa.x);
    const ry = slim ? top - NARROW_TREE.GAP : rail, rr = slim ? 8 : r;
    return `M ${f(pa.x)} ${f(y1)} V ${f(ry - rr)} Q ${f(pa.x)} ${f(ry)} ${f(pa.x + s * rr)} ${f(ry)} H ${f(pb.x - s * rr)} Q ${f(pb.x)} ${f(ry)} ${f(pb.x)} ${f(ry + rr)} V ${f(top)}`;
  }
  const y1 = pa.y + half(ka), y2 = pb.y - half(kb);
  const exit = ka === 'fam' ? slim?.exits?.[a] : null;
  const famRow = ka === 'fam' ? fam[a.slice(4)]?.row : null;
  const y0 = exit ? exit.y : famRow != null && famRow % 2 === 0 && pb.y > row2 ? row2 + 30 : y1;
  // Out through the gap under the family and down the outer side of its column; the line goes on from there (sx).
  let out = '', sx = pa.x;
  if (exit?.gap != null) {
    const s = Math.sign(exit.x - pa.x), q = 8;
    out = `V ${f(exit.gap - q)} Q ${f(pa.x)} ${f(exit.gap)} ${f(pa.x + s * q)} ${f(exit.gap)} H ${f(exit.x - s * q)} Q ${f(exit.x)} ${f(exit.gap)} ${f(exit.x)} ${f(exit.gap + q)} `;
    sx = exit.x;
  }
  if (via) {
    // Down to the gap beside the target's column (on the side of the line's source), down that gap, then in above
    // the target through the space between the rows.
    const side = sx < pb.x - 0.5 ? -1 : 1;
    const gx = pb.x + side * via.gutter;
    const laneY = pb.y - via.up - half(kb) - 18;
    const hook = y2 - 16;
    const mm = (y0 + laneY) / 2;
    const r = 8;
    const in1 = -side;
    return `M ${f(pa.x)} ${f(y1)} ${out}V ${f(y0)} C ${f(sx)} ${f(mm)}, ${f(gx)} ${f(mm)}, ${f(gx)} ${f(laneY)} V ${f(hook - r)} Q ${f(gx)} ${f(hook)} ${f(gx + in1 * r)} ${f(hook)} H ${f(pb.x - in1 * r)} Q ${f(pb.x)} ${f(hook)} ${f(pb.x)} ${f(hook + r)} V ${f(y2)}`;
  }
  const m = (y0 + y2) / 2;
  return `M ${f(pa.x)} ${f(y1)} ${out}V ${f(y0)} C ${f(sx)} ${f(m)}, ${f(pb.x)} ${f(m)}, ${f(pb.x)} ${f(y2)}`;
}

// ---- lights --------------------------------------------------------------------------------------------------------

// How long a light runs after a one-off event (a message reaching Orqestra, work handed to a model, a delegation).
export const LIGHT_MS = 3200;

// The lights that run now, each along a line the layout drew, only for real work. Two kinds:
//   stream  a steady flow of pulses for as long as the work goes on: from the person who asked to Orqestra (also while
//           Orqestra only thinks, so the flow stops there until it hands out work), from Orqestra to the family and on
//           to each box that works (or from the agent that started it), from a maker to the product it writes, from a
//           reviewer to what it reviews. It stops when the work is done, blocked or stopped. Drawn by CSS, so the view
//           does not re-render for it.
//   burst   one quick light when something starts (a message reaches Orqestra, work is handed to a model).
// Teammates' work (Live Sync) runs the same lights from their box, so both people see the same thing.
//   ask     a slow light from Orqestra back to a person while it waits for their answer to its question.
// [{ id, d, tone: 'v' | 'g', kind: 'stream' | 'burst' | 'ask' }]
export function treeLights(tree, layout, now = Date.now()) {
  const out = [];
  const edge = (from, to) => layout.edges.find((e) => e.from === from && e.to === to);
  const light = (from, to, tone, kind) => {
    const e = edge(from, to);
    if (!e) return;
    const had = out.find((l) => l.id === e.id);
    if (!had) out.push({ id: e.id, d: e.d, tone, kind });
    else if (kind === 'stream' && had.kind === 'burst') Object.assign(had, { tone, kind });
  };
  const fresh = (t) => Number.isFinite(t) && t > 0 && now - t >= 0 && now - t < LIGHT_MS;
  const active = (tree.work || []).filter((w) => w.state !== 'past');
  // Who asked: the person whose work it is (a teammate's agents carry their user id; everything else is yours).
  const you = tree.people.find((p) => p.you);
  const personOf = (w) => (w.source === 'partner' ? tree.people.find((p) => p.personId === w.userId) : you);
  // Orqestra waits for someone's answer: a slow light from Orqestra to each person it asked (backwards along their
  // line), before their own flow so it wins on that line.
  for (const id of tree.orq.waitingFor || []) light(id, 'orq', 'g', 'ask');
  const asking = new Set();
  for (const w of active) { const p = personOf(w); if (p) asking.add(p.id); }
  if (tree.orq.mine && you) asking.add(you.id);
  for (const uid of tree.orq.thinkingFor || []) { const p = tree.people.find((x) => x.personId === uid); if (p) asking.add(p.id); }
  for (const id of asking) light(id, 'orq', 'g', 'stream');
  if (fresh(tree.orq.askedAt) && you) light(you.id, 'orq', 'g', 'burst');
  for (const w of active) {
    const tone = w.state === 'review' ? 'g' : 'v';
    if (w.parent) light(w.parent, w.id, tone, 'stream');
    else { light('orq', `fam:${w.family}`, 'v', 'stream'); light(`fam:${w.family}`, w.id, tone, 'stream'); }
  }
  for (const p of tree.products || []) {
    if (p.building && p.makerShown && active.some((w) => w.id === p.maker && w.state === 'work')) light(p.maker, p.id, 'g', 'stream');
    for (const b of p.builtBy || []) if (active.some((w) => w.id === b && w.state === 'work')) light(b, p.id, 'g', 'stream');
    for (const r of p.reviewedBy) if (active.some((w) => w.id === r && w.state === 'review')) light(r, p.id, 'g', 'stream');
  }
  return out;
}

// How long Orqestra's thinking stays on its box after it ends with nothing busy after it. A plan that starts by itself
// takes over within that moment (handing out the work), so the box does not flash "Ready", and the light from you does
// not start again, between the plan and the run. Anything busy takes over at once.
export const THINK_HOLD_MS = 900;
// held: the thinking Orqestra last shown ({ orq, until }, until 0 while it still thinks) or null. Returns the Orqestra
// to show now and the hold to keep for the next call.
export function heldThinking(orq, held, now = Date.now()) {
  if (orq.thinking) return { orq, held: { orq, until: 0 } };
  if (orq.busy || !held) return { orq, held: null };
  const until = held.until || now + THINK_HOLD_MS;
  return now < until ? { orq: held.orq, held: { orq: held.orq, until } } : { orq, held: null };
}

// Whether a light depends on the clock now (a burst), so the view only ticks while one runs. Streams are CSS.
export function lightsPending(tree, now = Date.now()) {
  const soon = (t) => Number.isFinite(t) && t > 0 && now - t < LIGHT_MS;
  return soon(tree.orq.askedAt);
}

// ---- working together from the tree (phase 4) -----------------------------------------------------------------------

export const MESSAGE_MAX = 4000;
export const TASK_TITLE_MAX = 200;

// What a click on a box lets the person do, from what really exists: the team chat and the shared checklist (a shared
// project), a direct request to a team agent (the team runner), the chat (Orqestra's own agents), and the product
// preview. ctx: { shared, canAsk(agentId) }. Each action: { id, label, hint, kind: 'compose' | 'button' }.
export function actionsFor(item, ctx = {}) {
  if (!item) return [];
  const shared = Boolean(ctx.shared);
  if (item.kind === 'person') {
    if (!shared) return [];
    const p = item.data;
    const name = p.you ? 'yourself' : p.name;
    return [
      ...(p.you ? [] : [{ id: 'message', kind: 'compose', label: `Message ${p.name}`, hint: `Goes to the group chat, addressed to ${p.name}.`, placeholder: `Write to ${p.name}…`, max: MESSAGE_MAX }]),
      { id: 'task', kind: 'compose', label: p.you ? 'Give yourself a task' : `Give ${p.name} a task`, hint: `Added to the shared tasks with ${name} as holder.`, placeholder: 'What should be done?', max: TASK_TITLE_MAX },
    ];
  }
  if (item.kind === 'agent') {
    const w = item.data;
    const name = w.agentName || w.name;
    if (w.source === 'partner') {
      if (!shared) return [];
      const owner = ctx.personName?.(w.userId) || 'the teammate';
      return [{ id: 'message', kind: 'compose', label: `Message ${owner} about it`, hint: `${name} runs on ${owner}'s computer; the message goes to the group chat.`, placeholder: `Write to ${owner}…`, max: MESSAGE_MAX }];
    }
    if (w.source === 'run' && w.agentId && ctx.canAsk?.(w.agentId)) {
      return [{ id: 'ask', kind: 'compose', label: `Ask ${name}`, hint: `A direct request: ${name} works on it alone, on its own model.`, placeholder: `What should ${name} do?`, max: MESSAGE_MAX }];
    }
    return [{ id: 'chat', kind: 'button', label: 'Write to it in the chat', hint: 'Starts a message in the chat addressed to it. Orqestra reads it and decides who answers.' }];
  }
  if (item.kind === 'prod') return [{ id: 'open', kind: 'button', label: 'Open', hint: '' }];
  if (item.kind === 'gh') return item.data.url ? [{ id: 'github', kind: 'button', label: item.data.state === 'pr' ? 'Open the pull request' : 'Open on GitHub', hint: '' }] : [];
  return [];
}

// The start of a chat message addressed to an agent: "To Writer 1 (GPT-6.1 Sol): ".
export function chatAddress(w) {
  const name = String(w?.agentName || w?.name || 'the agent').replace(/\s+/g, ' ').trim().slice(0, 60);
  const model = w?.agentName && w.name && w.name !== w.agentName ? ` (${w.name})` : '';
  return `To ${name}${model}: `;
}

// A group chat message addressed to a person, optionally about one of their agents' tasks. null when nothing to send.
export function addressed(name, text, about = null) {
  const body = String(text || '').trim();
  if (!body) return null;
  const head = `@${String(name || '').replace(/\s+/g, ' ').trim() || 'teammate'}${about ? ` (about “${String(about).slice(0, 120)}”)` : ''}`;
  const out = `${head} ${body}`;
  return out.length > MESSAGE_MAX ? null : out;
}

// A task title for the shared checklist: one line, trimmed. null when empty or too long.
export function taskTitle(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t && t.length <= TASK_TITLE_MAX ? t : null;
}

// What a product box shows as its picture, from the product's real files only (Friends §6):
//   image  the product is a picture (its entry file), shown as it is
//   page   a website or game made of files: its entry page, drawn small in a locked frame
//   app    a running app: its own preview address (a still of it is kept on this computer, main/team/product-stills.ts)
//   doc    a document: a small page with its title and the start of its text (only the title when the text is not on
//          this computer, such as a teammate's document)
//   none   no picture yet: a stopped app shows its last still from this computer, else a small window with its name
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
export function thumbSource(p) {
  if (!p) return { type: 'none' };
  const files = Array.isArray(p.files) ? p.files.length : 0;
  const at = p.updatedAt || 0;
  const title = String(p.name || '').trim();
  if (p.kind === 'document') return { type: 'doc', entry: files ? p.entry : null, projectId: files ? p.projectId || null : null, at, title };
  if (p.kind === 'app') {
    const still = p.projectId && p.id ? { projectId: p.projectId, productId: String(p.id) } : {};
    return p.app?.status?.state === 'running' && p.app.host ? { type: 'app', host: p.app.host, at, ...still } : { type: 'none', app: p.app?.status?.state || 'stopped', title, ...still };
  }
  if (!files || !p.entry) return { type: 'none', title };
  return { type: IMAGE.test(p.entry) ? 'image' : 'page', entry: p.entry, at };
}

// A document's first look, for its picture: its first heading as the title (else the product's name) and the start of
// the text after it, without Markdown's marks.
export function docGlance(raw, fallback = '') {
  const text = String(raw || '').slice(0, 20_000);
  const head = /^ {0,3}#{1,3}[ \t]+(.+?)[ \t#]*$/m.exec(text);
  const title = (head?.[1] || '').replace(/[*_`]+/g, '').trim() || String(fallback || '').trim();
  const rest = head ? text.slice(head.index + head[0].length) : text;
  const body = rest.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#*_`>|~-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
  return { title, body };
}
