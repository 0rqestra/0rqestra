// A team run as one JSON report (Export run report on the run card): what was asked and planned, every call with its
// model, level, tokens, cost and time, the reviews and their findings, what the app checked (integration, connection,
// tests, the visual check) and what it did not, the totals and the spend against the caps, and when it all happened.
// It is for following up a run after the fact (docs/ai-arkitektur-rotorsaker.md, G10 and G12, "full logs"), so it is
// built only from the run as the app saw it, never from a model's account of it.
//
// The report leaves the computer, so it is cleaned before it is written: absolute paths lose their home and workspace
// prefixes, anything shaped like a key, token or password is replaced, and the only chat text in it is the request
// that started the work and the plan. Agents' answers, the Manager's replies and the preview's output are never in it.

import { parsePlan, parsePlanRequest } from './live-chat.mjs';
import { runFiles } from './calm-run.mjs';

export const RUN_REPORT_FORMAT = 'orqestra-run-report';
export const RUN_REPORT_VERSION = 1;

const REDACTED = '[redacted]';
const MAX_TEXT = 4000;
const MAX_ITEMS = 500;
const MAX_KEYS = 200;
const MAX_DEPTH = 8;

// ---- Cleaning --------------------------------------------------------------------------------------------------

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Paths end at whitespace, quotes and brackets; a lookbehind keeps a URL's own path ("github.com/home/x") as it is.
const NOT_PATH = '\\s"\'<>`()\\[\\]{}';
const SEGMENT = `[^\\\\/${NOT_PATH}]+`;
const PATHS = [
  // Windows homes, with either slash: C:\Users\name → ~
  [new RegExp(`(?<![A-Za-z0-9])[A-Za-z]:[\\\\/]+Users[\\\\/]+${SEGMENT}`, 'gi'), '~'],
  // macOS and Linux homes, and root's: /Users/name, /home/name, /root → ~
  [new RegExp(`(?<![\\w.~-])/(?:Users|home)/${SEGMENT}`, 'g'), '~'],
  [/(?<![\w.~-])\/root(?=[\\/]|$|[\s"'<>`)\]},;:])/g, '~'],
  // macOS per-user temporary folders: /var/folders/xx/yyyy/T → <tmp>
  [new RegExp(`(?<![\\w.~-])/(?:private/)?var/folders/${SEGMENT}/${SEGMENT}/T(?=/|$)`, 'g'), '<tmp>'],
  // Any other absolute Windows path, and system folders elsewhere: the folders go, the file's own name stays.
  [new RegExp(`(?<![A-Za-z0-9])[A-Za-z]:[\\\\/]+(?:${SEGMENT}[\\\\/]+)*`, 'g'), '<path>/'],
  [new RegExp(`(?<![\\w.~-])/(?:tmp|var|private|opt|srv|mnt|media|workspace|workspaces|Volumes|usr|etc)(?:/${SEGMENT})*/(?=${SEGMENT})`, 'g'), '<path>/'],
];
const SECRETS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
  // Credentials in a URL: https://user:password@host → https://[redacted]@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REDACTED}@`],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, `$1 ${REDACTED}`],
  // Known key shapes: Anthropic and OpenAI, GitHub, Slack, AWS, Google, Stripe, JSON Web Tokens.
  [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bA(?:KIA|SIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\b[rsp]k_(?:live|test)_[A-Za-z0-9]{10,}/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  // name=value and "name": "value" where the name says it is secret (a number, such as a token count, is kept).
  [/\b([A-Za-z0-9_-]*(?:api[_-]?key|secret|token|password|passwd|pwd|credential|auth(?!or))[A-Za-z0-9_-]*)(["']?\s*[:=]\s*["']?)(?!\d+\b)([^\s"'&,;]{6,})/gi, `$1$2${REDACTED}`],
  // Anything else long and random enough to be a key: 40 or more letters and digits, with both in it.
  [/(?<![A-Za-z0-9_+/-])(?=[A-Za-z0-9_+/-]*\d)(?=[A-Za-z0-9_+/-]*[A-Za-z])[A-Za-z0-9_+/-]{40,}={0,2}/g, REDACTED],
];
// Object keys whose string values are always secret, whatever they look like.
const SECRET_KEY = /(?:api[_-]?key|secret|password|passwd|credential|authorization|cookie|private[_-]?key|(?:^|[_-]|access|refresh|id|auth|session|bearer)token)$/i;

// text with the given folders (the project's own, longest first) shown as <project>, homes as ~, other absolute
// folders as <path>, and key-like strings as [redacted]. Cut to max characters.
export function redactText(text, { roots = [], max = MAX_TEXT } = {}) {
  let s = String(text ?? '');
  const own = [...new Set((roots || []).filter((r) => typeof r === 'string' && r.replace(/[\\/]+$/, '').length > 1).map((r) => r.replace(/[\\/]+$/, '')))].sort((a, b) => b.length - a.length);
  for (const root of own) {
    // Either slash, and Windows folders in any case.
    const pattern = escape(root).replace(/\\\\|\//g, '[\\\\/]');
    s = s.replace(new RegExp(pattern, /^[A-Za-z]:/.test(root) ? 'gi' : 'g'), '<project>');
  }
  for (const [re, to] of PATHS) s = s.replace(re, to);
  for (const [re, to] of SECRETS) s = s.replace(re, to);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

// Any value made safe to write: strings cleaned, secret-named keys replaced, sizes and depth bounded, functions and
// undefined left out.
export function redactValue(value, o = {}, depth = 0) {
  if (value == null) return null;
  if (typeof value === 'string') return redactText(value, o);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'object' || depth >= MAX_DEPTH) return null;
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => redactValue(v, o, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value).slice(0, MAX_KEYS)) {
    if (v === undefined || typeof v === 'function') continue;
    const key = redactText(k, { ...o, max: 120 });
    out[key] = typeof v === 'string' && SECRET_KEY.test(k) ? REDACTED : redactValue(v, o, depth + 1);
  }
  return out;
}

// ---- What the report holds ---------------------------------------------------------------------------------------

const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);
const num = (n) => (Number.isFinite(n) ? n : null);
const str = (v, n = MAX_TEXT) => (typeof v === 'string' && v ? v.slice(0, n) : null);
const list = (v) => (Array.isArray(v) ? v : []);

// The message that started the run's plan, the plan itself and the request before it (the latest message the person
// or automatic recovery sent before the plan). Only the plan and the request: the rest of the reply is chat.
export function runContext(messages, runId) {
  const all = list(messages);
  const at = all.findIndex((m) => m?.planStarted === runId);
  const planMessage = at >= 0 ? all[at] : null;
  const runAt = all.findIndex((m) => m?.kind === 'team' && m.run?.id === runId);
  const before = at >= 0 ? at : runAt >= 0 ? runAt : all.length;
  const request = all.slice(0, before).findLast((m) => m?.kind === 'user') ?? null;
  const planned = planMessage?.planning?.status === 'done' && planMessage.planning.plan ? planMessage.planning.plan : planMessage ? parsePlan(planMessage.text).plan : null;
  const planRequest = planMessage ? parsePlanRequest(planMessage.text).brief : null;
  return { request, plan: planned, planRequest, plannedBy: planMessage?.planning?.plannerName ?? null };
}

const planOf = (plan) => plan && {
  goal: str(plan.goal),
  products: list(plan.products).map((p) => ({ id: p.id, name: p.name, folder: p.folder ?? '', kind: p.kind ?? 'web' })),
  rules: list(plan.rules),
  brief: plan.brief ?? null,
  team: list(plan.team),
  tasks: list(plan.tasks).map((t) => ({ id: t.id, title: t.title, role: t.role, goal: str(t.goal), dependsOn: list(t.dependsOn), deliverables: list(t.deliverables), product: t.product ?? null, agent: t.agent ?? null, model: t.model ?? null, effort: t.effort ?? null, why: t.why ?? null, panel: t.panel === true, requires: list(t.requires), review: list(t.review), handoff: t.handoff ?? null })),
};

const reviewOf = (r) => (r ? { approved: Boolean(r.approved), problems: list(r.problems) } : null);
const taskOf = (t, nameOf) => ({
  id: t.id, title: t.title, role: t.role, product: t.product ?? null, status: t.status, attempt: num(t.attempt),
  agent: (t.agentId && nameOf?.(t.agentId)) || t.plannedAgentName || null, agentId: t.agentId ?? t.plannedAgentId ?? null, tool: t.tool ?? null,
  dependsOn: list(t.dependsOn), deliverables: list(t.deliverables), origin: t.origin ?? null,
  note: str(t.note), reason: t.reason ? { kind: t.reason.kind ?? null, title: str(t.reason.title, 400) } : null,
  files: list(t.files).map((f) => ({ path: f.path, bytes: num(f.bytes) })),
  review: reviewOf(t.review),
  reviews: Object.fromEntries(Object.entries(t.reviews || {}).map(([id, r]) => [id, { reviewer: nameOf?.(id) || id, ...reviewOf(r) }])),
  foundAndFixed: list(t.caught),
  brief: t.brief ? { summary: str(t.brief.summary), unresolved: list(t.brief.unresolved) } : null,
  result: t.result ?? null,
  skills: list(t.skills).map((s) => ({ agentId: s.agentId, kind: s.kind, loaded: list(s.loaded).map((x) => x?.name ?? x), refused: list(s.refused) })),
  switches: list(t.switches),
});

// One row per request the runner made (main/team/usage-ledger.ts UsageEntry), in order.
const callOf = (e) => ({
  seq: num(e.seq), role: e.role ?? null, task: e.taskId ?? null, agent: e.agentName ?? null, agentId: e.agentId ?? null, tool: e.tool ?? null,
  model: e.model ?? null, effort: e.effort ?? null, kind: e.kind ?? null, attempt: num(e.attempt), outcome: e.outcome ?? null,
  tokens: { input: num(e.inputTokens), cached: num(e.cachedInputTokens), output: num(e.outputTokens) },
  costMicros: num(e.costMicros), timing: e.timing ? { queueMs: num(e.timing.queueMs), firstOutputMs: num(e.timing.firstOutputMs), durationMs: num(e.timing.durationMs) } : null,
  promptChars: num(e.promptChars), sections: e.sections ?? null,
});

// Sums over the calls, saying how many did not report tokens or cost (they are left out of the sums, not counted as 0).
export function callTotals(calls) {
  const sum = (pick) => calls.reduce((n, c) => n + (pick(c) ?? 0), 0);
  const byModel = {};
  for (const c of calls) {
    const key = `${c.tool ?? 'unknown'}:${c.model ?? 'default'}${c.effort ? `:${c.effort}` : ''}`;
    const row = byModel[key] ?? (byModel[key] = { tool: c.tool, model: c.model, effort: c.effort, calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 });
    row.calls += 1; row.inputTokens += c.tokens.input ?? 0; row.outputTokens += c.tokens.output ?? 0; row.costMicros += c.costMicros ?? 0;
  }
  return {
    calls: calls.length, failed: calls.filter((c) => c.outcome === 'failed').length, retries: calls.filter((c) => (c.attempt ?? 1) > 1).length,
    inputTokens: sum((c) => c.tokens.input), cachedInputTokens: sum((c) => c.tokens.cached), outputTokens: sum((c) => c.tokens.output),
    costMicros: sum((c) => c.costMicros), durationMs: sum((c) => c.timing?.durationMs), queueMs: sum((c) => c.timing?.queueMs),
    withoutTokens: calls.filter((c) => c.tokens.input == null && c.tokens.output == null).length, withoutCost: calls.filter((c) => c.costMicros == null).length,
    byModel: Object.values(byModel),
  };
}

// What the app checked, and what it did not: each check keeps its own "not run" and reason.
const checksOf = (run) => ({
  build: run.verification?.build ?? 'not_run',
  tests: run.tests ? { state: run.tests.state ?? 'not_run', note: str(run.tests.note), suites: list(run.tests.suites).map((x) => ({ root: x.root, kind: x.kind, state: x.state, passed: num(x.passed), failed: num(x.failed), note: str(x.note) })) } : { state: 'not_run', note: 'The app did not run the project\'s tests for this run.' },
  integration: run.integration ?? { state: 'not_run', note: null, problems: [] },
  connection: run.connection ?? null,
  visual: Object.entries(run.visual || {}).map(([id, v]) => ({ product: id, name: v?.name ?? id, state: v?.state || 'unknown', rounds: num(v?.round), fixed: num(v?.fixed), problems: list(v?.problems), reason: v?.note ?? null })),
  // Products the run wrote files for that have no visual state: nobody looked at them.
  notLookedAt: list(run.products).filter((p) => p?.id && !(run.visual || {})[p.id] && runFiles(run).some((f) => !p.folder || String(f).toLowerCase().startsWith(`${String(p.folder).toLowerCase()}/`))).map((p) => p.id),
  reviewed: num(run.verification?.reviewed), unreviewed: num(run.verification?.unreviewed),
});

// What the runner's own ledger keeps for the run (main/access runDetails, desktop only): compact results and checks.
// Agents' answers are left out; of each answer only who gave it, when in the run and how long it was.
const ledgerOf = (details) => details && {
  results: details.results ?? {},
  checks: details.checks ?? null,
  finished: details.finished ?? null,
  answers: list(details.details).filter((d) => !String(d?.kind).startsWith('usage:')).map((d) => ({ task: d.taskId ?? null, kind: d.kind ?? null, agent: d.agent ?? null, attempt: num(d.attempt), outcome: d.outcome ?? null, chars: typeof d.text === 'string' ? d.text.length : null })),
};

// The report. run: the run as the chat keeps it (live-chat.mjs applyTeamEvent); messages: the chat it is in (for the
// request and the plan); nameOf: an agent id's name; details: the runner's ledger when this app has it; app: the
// version and platform; roots: folders to show as <project>; at: when it was exported.
export function buildRunReport({ run, messages = [], nameOf = null, details = null, app = null, roots = [], at = Date.now() } = {}) {
  if (!run || typeof run !== 'object') throw new Error('There is no run to export.');
  const context = runContext(messages, run.id);
  const calls = list(run.usageEntries).map(callOf).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const requestText = context.request ? String(context.request.text ?? '') : null;
  const report = {
    format: RUN_REPORT_FORMAT, version: RUN_REPORT_VERSION, exportedAt: iso(at),
    app: app ? { version: app.version ?? null, platform: app.platform ?? null, web: Boolean(app.web) } : null,
    run: {
      id: run.id, status: run.status, goal: str(run.goal), startedAt: iso(run.startedAt), endedAt: iso(run.endedAt), retriedAt: iso(run.retriedAt),
      durationMs: Number.isFinite(run.startedAt) && Number.isFinite(run.endedAt) ? run.endedAt - run.startedAt : null,
      interrupted: run.interrupted === true, undone: Boolean(run.undone), needsPerson: run.needsPerson === true,
      pause: run.pause ?? null, autoReplan: run.autoReplan ?? null, summary: str(run.summary),
    },
    request: requestText == null ? null : { text: requestText, auto: context.request.auto ?? null, at: iso(context.request.at ?? context.request.createdAt) },
    planning: { by: run.planning?.by ?? null, name: run.planning?.name ?? context.plannedBy, tool: run.planning?.tool ?? null, model: run.planning?.model ?? null, effort: run.planning?.effort ?? null, elapsedMs: num(run.planning?.elapsedMs), usage: run.planning?.usage ?? null, request: context.planRequest ?? null },
    plan: planOf(context.plan) ?? { goal: str(run.goal), products: list(run.products), tasks: list(run.tasks).map((t) => ({ id: t.id, title: t.title, role: t.role, dependsOn: list(t.dependsOn), deliverables: list(t.deliverables), product: t.product ?? null })), fromRun: true },
    mode: run.mode ?? null,
    bestOf: run.bestOf ?? null,
    tasks: list(run.tasks).map((t) => taskOf(t, nameOf)),
    calls,
    checks: checksOf(run),
    verification: run.verification ?? null,
    github: run.github ? { state: run.github.state, repo: run.github.repo, branch: run.github.branch, url: run.github.url ?? null } : null,
    decisions: list(run.decisions).map((d) => ({ key: d?.key ?? null, title: str(d?.title, 300), fresh: d?.fresh === true })),
    totals: { calls: num(run.calls), fromCalls: callTotals(calls), runner: run.totals ?? null, usage: run.usage ?? null },
    // What was spent against the caps that held it (the request budget, the chain of rounds it belongs to).
    spend: { budget: run.budget ?? null, chain: run.chain ?? null, costMicros: callTotals(calls).costMicros },
    stats: { parallel: run.parallel ?? null, reviews: run.reviews ?? null, capacity: list(run.capacity), slowCalls: num(run.slowCalls), starts: run.starts ?? null },
    files: runFiles(run),
    timeline: list(run.log).map((e) => ({ ...e, at: iso(e.at) })),
    ledger: ledgerOf(details),
  };
  return redactValue(report, { roots });
}

// The file name: the run's start and id, nothing a person typed.
export function runReportFileName(run) {
  const when = Number.isFinite(run?.startedAt) ? new Date(run.startedAt).toISOString().slice(0, 16).replace(/[:T]/g, '-') : 'run';
  const id = String(run?.id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  return `Run report ${when}${id ? ` ${id}` : ''}.json`;
}

export const runReportText = (report) => `${JSON.stringify(report, null, 2)}\n`;
