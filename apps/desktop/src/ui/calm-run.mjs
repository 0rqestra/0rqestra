// What a finished team run says in the chat (unified-conversation-plan §5.1): an end message written by code from the
// run's real state, shown under the run when it needs attention, and the files it wrote (for automatic re-planning).
//
// The end message never trusts a model's claim: a requirement is finished only when its task is done; a task that
// finished without review or test is said to be unverified; what is open is named, with the reason the app saw.

import { liveModel, modelLabel } from './reply-facts.mjs';
import { ORQESTRA_AI } from './flavor-ui.mjs';
import { anyFailed, resumable, resumeAtText, slowLine } from './live-chat.mjs';

const listOf = (items, max = 4) => {
  const names = items.slice(0, max).map((t) => `“${String(t).slice(0, 80)}”`);
  const more = items.length - names.length;
  return more > 0 ? `${names.join(', ')} and ${more} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || '';
};

const REASON_HELP = {
  signed_out: 'Sign the tool in again (AI accounts), then ask me to continue.',
  usage_limit: 'The tool reached its usage limit. Wait until it resets or choose another model, then ask me to continue.',
  model_unavailable: 'The model is not available. Choose another model for the agent, then ask me to continue.',
  limit: 'The request budget for this work is used up. Ask me to continue to give it a new budget.',
  access: 'Allow it in Computer access (the button on the task above), then press Retry there. Nothing was planned again.',
  user_input: 'An agent needs an answer from you in this chat. Answer it and the work continues.',
};

// Orqestra AI refused a task's request (orqestra-ai.ts REFUSALS: the credits are used up, a budget, too many requests).
// Its own words say what happened and what to do. The runner's general sentence about a plan's usage limit and backup
// agents does not apply: every Orqestra AI agent draws on the same credits, so another model or agent cannot continue.
const orqestraRefusal = (t) => (t?.reason?.kind === 'usage_limit' && t.reason.provider === ORQESTRA_AI && t.reason.said ? String(t.reason.said).replace(/\s+/g, ' ').trim() : '');
// Orqestra AI got no answer for a task (the AI company behind the model failed or did not answer in time, ai-gateway
// core.ts): its words name the company and say that nothing was charged. Asking again later usually works.
const orqestraFailure = (t) => (t?.reason?.kind === 'unknown' && t.reason.provider === ORQESTRA_AI && t.reason.said ? String(t.reason.said).replace(/\s+/g, ' ').trim() : '');
const openTask = (t) => t.status !== 'done' && t.status !== 'unverified';

// The person's own Orqestra AI credits stopped the run (not a budget or a busy minute): Plan and usage is the way on,
// as on the card in the chat (quotaNotice in live-chat.mjs).
export function creditsStopped(run) {
  return (run?.tasks || []).some((t) => openTask(t) && /\bis used up\b/i.test(orqestraRefusal(t)) && !/budget/i.test(orqestraRefusal(t)));
}

// What a finished run did not put into the folder, for its card: one line, and each file with why.
export function unfinishedFiles(changes) {
  const files = changes?.held || [];
  if (!files.length) return null;
  const n = files.length;
  return { text: `Not finished: ${n} file${n === 1 ? ' is' : 's are'} not in your folder.`, files, needsTeam: files.some((f) => f.needsTeam) };
}

// A run's files that are in the person's folder, and where the versions they replaced are (main/access/run-backups.ts).
export function addedFiles(changes) {
  const n = changes?.applied || 0;
  if (!n) return null;
  return `${n} file${n === 1 ? ' is' : 's are'} in your folder.${changes.saved ? ` The versions they replaced are saved for 30 days in ${changes.saved}.` : ''}`;
}

// An instruction the app sent to the Manager by itself (automatic recovery: another round, or a decision the team
// needs). The person did not write it, so the chat shows one quiet line for it instead of their own bubble, with the
// full text behind it. The run card above already names what is left, so the line stays short.
export function autoStep(m) {
  if (!m || m.kind !== 'user' || !m.auto) return null;
  if (m.auto === 'decision') return { icon: 'chat', text: 'Asked the Manager to decide how to go on' };
  if (m.auto === 'scope') return { icon: 'retry', text: 'Asked the Manager to plan without what you did not ask for' };
  if (m.auto === 'repair') return { icon: 'retry', text: 'The published version failed its checks, so the Manager got it to repair' };
  return { icon: 'retry', text: 'Sent what is left to the Manager for another round' };
}

// The message the chat shows when the run has ended. recovery: what automatic recovery decided (autoRecovery in
// live-chat.mjs, or the mark it left on the run: 'sent' / 'decision' when it planned another round, { stopped } when
// it would not).
const testCount = (t) => {
  const passed = t.suites.reduce((n, x) => n + x.passed, 0);
  const failed = t.suites.reduce((n, x) => n + x.failed, 0);
  return [failed ? `${failed} failed` : '', passed ? `${passed} passed` : ''].filter(Boolean).join(', ') || t.note.replace(/\.$/, '');
};
// What reviews found in parts that then passed (caught, from applyTeamEvent): found and fixed before it reached you.
export const fixedAfterReview = (t) => Boolean(t && t.status === 'done' && t.review?.approved && t.caught?.length);
export function fixedLine(tasks) {
  const n = (tasks || []).filter(fixedAfterReview).reduce((sum, t) => sum + t.caught.length, 0);
  if (!n) return '';
  return n === 1 ? 'The review found 1 problem along the way, and it was fixed.' : `The reviews found ${n} problems along the way, and they were fixed.`;
}

// "Done" says what was checked, never more (Philip, 27 December 2026: "Done. All parts are finished and checked." while
// the game still showed in 2D). Written and reviewed is every part; connected is the engine's check that the product uses
// the new files (main/team/runner.ts connect); tested is the project's own tests as the app ran them.
const CODE_FILE = /\.(m?[jt]sx?|cjs|html?|css|vue|svelte|py|rb|go|java|kt|cs|rs|swift|php)$/i;
const plainList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');
const checkedWhat = (run) => (run.connection?.checked === true ? 'written, reviewed and connected to the product' : 'written and reviewed');
// The finished product as the app looked at it in its preview (main/team/visual-check.ts): approved, with the problems
// that were fixed first, or what remains after the last round of fixes. A product that was not looked at says so, with
// the reason the runner gave (skipped: no reviewer takes pictures, a Node app with a dev server, the preview could not
// show it), so "Done" is never read as "someone looked at it" (G10). A product the run wrote files for that has no
// visual state at all, a check that did not finish, and a state this version does not know are said too. Empty when
// the run changed no product.
const VISUAL_KNOWN = new Set(['approved', 'reported', 'skipped', 'fixing', 'checking']);
const inFolder = (file, folder) => !folder || String(file).toLowerCase().startsWith(`${String(folder).toLowerCase()}/`);
const reasonText = (note) => String(note || '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '').slice(0, 240) || 'no reason was given';
export function visualLine(run) {
  const visual = run?.visual && typeof run.visual === 'object' ? run.visual : {};
  const looks = Object.values(visual).filter((v) => v && typeof v === 'object');
  const approved = looks.filter((v) => v.state === 'approved');
  const reported = looks.filter((v) => v.state === 'reported');
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const fixed = approved.reduce((n, v) => n + (v.fixed || 0), 0);
  const left = reported.reduce((n, v) => n + (v.problems?.length || 0), 0);
  const named = (v) => `“${String(v.name || 'the product').slice(0, 60)}”`;
  // Not looked at: skipped with its reason, and products the run wrote that never got a visual state.
  const files = runFiles(run);
  const unseen = (Array.isArray(run?.products) ? run.products : []).filter((p) => p && typeof p.id === 'string' && !visual[p.id] && files.some((f) => inFolder(f, p.folder)));
  const notLooked = [...looks.filter((v) => v.state === 'skipped').map((v) => ({ name: v.name, why: reasonText(v.note) })), ...unseen.map((p) => ({ name: p.name, why: 'no visual check ran' }))];
  const alone = notLooked.length === 1 && looks.length + unseen.length === 1;
  const fixing = looks.filter((v) => v.state === 'fixing');
  const unfinished = looks.filter((v) => v.state === 'checking' || !VISUAL_KNOWN.has(v.state));
  return [
    approved.length ? (fixed ? `Looked at the finished product in the app's preview: ${plural(fixed, 'problem')} fixed, then approved.` : "Checked visually in the app's preview: approved.") : '',
    reported.length ? `Checked visually in the app's preview: ${plural(left, 'problem')} remain${left === 1 ? 's' : ''} in ${listOf(reported.map((v) => v.name))} after the last round of fixes.` : '',
    notLooked.length ? `Not checked visually: ${alone ? notLooked[0].why : notLooked.slice(0, 4).map((x) => `${named(x)} (${x.why})`).join('; ')}${notLooked.length > 4 ? `; and ${notLooked.length - 4} more` : ''}.` : '',
    fixing.length ? `The visual check found problems in ${listOf(fixing.map((v) => v.name))} that were not fixed before the run ended.` : '',
    unfinished.length ? `The visual check of ${listOf(unfinished.map((v) => v.name))} did not finish, so ${unfinished.length === 1 ? 'it was' : 'they were'} not approved.` : '',
  ].filter(Boolean).join(' ');
}

function doneLine(total, run) {
  return total > 1 ? `Done. All ${total} parts are ${checkedWhat(run)}.` : `Done. The work is ${checkedWhat(run)}.`;
}

// A plan split in a shared project (splitForCoordination in live-chat.mjs): the run did the tasks that could start, and
// the rest waited for a teammate's files. From the plan message's queued part ({ plan, waitingFor, started, tries }).
// Null when nothing of the plan waited.
export function restOfPlan(queued) {
  const tasks = queued?.plan?.tasks;
  if (!Array.isArray(tasks) || !tasks.length) return null;
  return {
    titles: tasks.map((t) => String(t.title || 'a task')),
    who: (queued.waitingFor || []).filter(Boolean).join(' and ') || 'a teammate',
    started: Boolean(queued.started),
    stuck: !queued.started && (queued.tries || 0) >= 3,
  };
}

// The run did its part, but the plan is not finished while the rest waits: never "Done" for the whole goal.
function partLine(total, run, rest) {
  const first = total > 1 ? `The ${total} parts that could start are ${checkedWhat(run)}.` : `The part that could start is ${checkedWhat(run)}.`;
  const n = rest.titles.length;
  const named = listOf(rest.titles, 3);
  if (rest.started) return `${first} The rest of the plan (${named}) started when the files were free and runs below.`;
  if (rest.stuck) return `${first} The plan is not finished: ${named} could not start. Ask the Manager to plan ${n === 1 ? 'it' : 'them'} again.`;
  return `${first} The plan is not finished: ${named} ${n === 1 ? 'waits' : 'wait'} for files that ${rest.who} ${/ and /.test(rest.who) ? 'hold' : 'holds'}, and ${n === 1 ? 'starts by itself' : 'start by themselves'} when they are free.`;
}

// Automatic recovery asked the Manager for another round (run.autoReplan 'sent' or 'decision'), so the run says one is
// planned and offers no button. When the Manager's answer to the latest such request has ended without a plan, a brief
// for the Planner or a question to the person (it only explained, or the answer failed), no round is coming: the run
// then reads as what it is, not finished, with its button back, instead of promising a round that never starts.
const ROUND = /<orqestra-(?:plan|plan-request)>[\s\S]*<\/orqestra-(?:plan|plan-request)>\s*$|<orqestra-question>/;
export function replanAnswered(messages, runMessageId) {
  const list = Array.isArray(messages) ? messages : [];
  const at = list.findIndex((m) => m?.id === runMessageId);
  const mark = at < 0 ? null : list[at].run?.autoReplan;
  if (mark !== 'sent' && mark !== 'decision') return false;
  // What follows this run, up to the next run (a round that came is that run).
  const later = list.slice(at + 1);
  const next = later.findIndex((m) => m?.kind === 'team');
  const own = next < 0 ? later : later.slice(0, next);
  const ask = own.map((m) => m?.kind === 'user' && (m.auto === 'replan' || m.auto === 'decision')).lastIndexOf(true);
  if (ask < 0) return false;
  const reply = own.slice(ask + 1).find((m) => m?.kind === 'assistant');
  if (!reply || reply.status === 'streaming') return false;
  return !reply.planning && !ROUND.test(String(reply.text || ''));
}

// The last sentence of a published project's end message: a deploy that was refused or failed says so, with the
// server's reason; only a real deploy is "not verified yet" (its automatic check of these files is still to come).
function publishedLine(published, looked) {
  const deploy = published && typeof published === 'object' ? published.deploy : null;
  const why = reasonText(published?.reason).replace(/^no reason was given$/, 'the server gave no reason');
  if (deploy === 'refused') return `Deploy refused: ${why}. The hosted app does not have these files.`;
  if (deploy === 'failed') return `Deploy failed: ${why}. The hosted app is not verified with these files.`;
  return `Not verified yet: the published app has not been checked with these files${looked ? ' (the check above used the preview)' : ''}.`;
}

// rest: what of the run's plan still waits (restOfPlan). With it, a run that finished its own tasks is a part, not Done.
// published: the project's app is published and checked by the server, so finished code is not yet a product that works.
// true: a version of it really runs (verified-delivery.mjs publishedOf); { deploy: 'refused' | 'failed', reason }: the
// latest deploy did not happen or failed, which the card says instead of promising a check that will not come (G12).
export function runEndMessage(run, { rest = null, published = false } = {}) {
  if (!run || run.status === 'running') return null;
  const tasks = run.tasks || [];
  const done = tasks.filter((t) => t.status === 'done');
  const unverified = tasks.filter((t) => t.status === 'unverified');
  const open = tasks.filter((t) => t.status !== 'done' && t.status !== 'unverified');
  const titles = (list) => listOf(list.map((t) => t.title));
  const total = tasks.length;
  const mark = run.autoReplan;
  // New files nothing in the product uses yet: built and approved, but the person does not see them.
  const unconnected = Array.isArray(run.connection?.unconnected) ? run.connection.unconnected : [];
  if (run.status === 'paused') {
    // Counted from the engine's task statuses, never by a model.
    const why = run.pause?.reason === 'usage' ? 'No AI that may do the rest has usage left.' : 'The budget for this piece of work is used up.';
    const when = run.pause?.reason === 'usage' && run.pause.resetsAt ? ` It can continue after ${new Date(run.pause.resetsAt * 1000).toLocaleString()}.` : '';
    // "Nothing failed" only when nothing did (a run saved before the engine kept failures apart could say it falsely).
    const failedToo = anyFailed(run);
    return { tone: 'paused', text: `Paused. ${done.length} of ${total} parts are finished${unverified.length ? `, ${unverified.length} more delivered but not reviewed` : ''}. ${why}${when} ${failedToo ? 'Some parts also failed and need you; Resume continues the ones that wait.' : 'Nothing failed because of this; Resume continues from here.'}` };
  }
  // The app stopped the run by itself (the window went away or the app closed): ready to resume where it was.
  if (resumable(run)) {
    const left = total - done.length - unverified.length;
    return { tone: 'stopped', text: [`Ready to resume. The app stopped the work when the window closed; ${done.length + unverified.length} of ${total} parts were finished.`, left ? `Resume continues the ${left === 1 ? 'part that was not finished' : `${left} parts that were not finished`} from where ${left === 1 ? 'it' : 'they'} stopped.` : 'Resume runs the checks that were left.'].join(' ') };
  }
  if (run.status === 'stopped') {
    // A part can have written its files and still wait for its review when the person stops: those files stay too.
    return { tone: 'stopped', text: [`Stopped. ${done.length + unverified.length} of ${total} parts were finished before the stop.`, done.length + unverified.length || runFiles(run).length ? 'Files already written stay in the project folder.' : ''].filter(Boolean).join(' ') };
  }
  // The project's tests, as the app ran them: said plainly, and a failing test is never "done".
  const tests = run.tests && !run.tests.running ? run.tests : null;
  const testLine = !tests || !tests.suites?.length ? '' : tests.state === 'passed' ? `The project's tests pass when the app runs them (${testCount(tests)}).` : tests.state === 'failed' ? `The project's tests fail when the app runs them (${testCount(tests)}).` : `The project's tests were not run: ${tests.note.replace(/^.*?: /, '').replace(/\.$/, '')}.`;
  // The build, as the app ran it: a failing build is never "done".
  const buildFailed = run.verification?.build === 'failed';
  const buildLine = run.verification?.build === 'passed' ? 'The project builds when the app runs it.' : buildFailed ? "The project's build fails when the app runs it." : '';
  // Code with no tests the app could run is said to be untested, so nobody reads "Done" as "it works".
  const untested = !testLine && runFiles(run).some((f) => CODE_FILE.test(f)) ? 'Not tested: the project has no tests the app could run, so try it in the preview.' : '';
  if (!open.length && !unverified.length && !unconnected.length && tests?.state !== 'failed' && !buildFailed) {
    const looked = visualLine(run);
    if (rest) return { tone: 'partial', text: [partLine(total, run, rest), fixedLine(done), buildLine, testLine || untested, looked].filter(Boolean).join(' ') };
    if (published && runFiles(run).some((f) => CODE_FILE.test(f))) {
      const lead = total > 1 ? `Implementation complete. All ${total} parts are ${checkedWhat(run)}.` : `Implementation complete. The work is ${checkedWhat(run)}.`;
      // What was not tested stays said here too: a published app is no test of these files.
      return { tone: 'implemented', text: [lead, fixedLine(done), buildLine, testLine || untested, looked, publishedLine(published, looked)].filter(Boolean).join(' ') };
    }
    return { tone: 'done', text: [doneLine(total, run), fixedLine(done), buildLine, testLine || untested, looked].filter(Boolean).join(' ') };
  }
  if (!open.length && !unverified.length && unconnected.length && tests?.state !== 'failed' && !buildFailed) {
    const shown = unconnected.slice(0, 3);
    const files = unconnected.length > 3 ? `${shown.join(', ')} and ${unconnected.length - 3} more` : plainList(shown);
    const it = unconnected.length === 1 ? 'it' : 'them';
    const lead = `${total > 1 ? `All ${total} parts are written and reviewed` : 'The work is written and reviewed'}, but nothing in the product uses ${files} yet, so you will not see ${it} in the product.`;
    if (mark === 'sent' || mark === 'decision') return { tone: 'working', text: `${lead} I am planning another round to connect ${it}.` };
    const stoppedWhy = mark && typeof mark === 'object' ? mark.stopped : null;
    const next = stoppedWhy === 'replans' ? `I planned two more rounds without connecting ${it}, so I stopped here. Tell me where ${it} should be used, or ask me to try again.` : stoppedWhy === 'budget' ? REASON_HELP.limit : `Ask me to connect ${it}.`;
    return { tone: 'unverified', text: [lead, testLine || untested, next].filter(Boolean).join(' ') };
  }
  // Orqestra is handling it: another round is planned. Not a failure (yet), so it reads as progress.
  if (mark === 'sent' || mark === 'decision') {
    const rest = [...open, ...unverified];
    return { tone: 'working', text: `${done.length} of ${total} parts are finished. I am planning another round for ${titles(rest)}${unverified.length ? ', including checks of the work that was not verified' : ''}.` };
  }
  const lines = [];
  if (!open.length && !unverified.length) {
    lines.push('The work is written, but the checks the app ran do not pass, so it is not done.');
  } else if (!open.length) {
    lines.push(`The work is written, but ${unverified.length === total ? 'none of it' : `${titles(unverified)}`} could not be verified (no review or test approved it). Treat ${unverified.length === 1 ? 'it' : 'those parts'} as unchecked.`);
  } else {
    lines.push(`Not finished: ${done.length + unverified.length} of ${total} parts are done.`);
    if (done.length) lines.push(`Finished: ${titles(done)}.`);
    if (unverified.length) lines.push(`Written but not verified: ${titles(unverified)}.`);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const waitedOn = (t) => (t.dependsOn || []).map((d) => byId.get(d)).find((d) => d && d.status !== 'done' && d.status !== 'unverified');
    const why = (t) => {
      if (t.reason?.title) return t.reason.title;
      if (['waiting', 'queued'].includes(t.status)) { const d = waitedOn(t); return d ? `waited for “${String(d.title).slice(0, 60)}”` : 'not started'; }
      if (t.status === 'stopped') return 'stopped';
      return t.note || (t.status === 'blocked' ? 'blocked' : 'it failed');
    };
    // A part Orqestra AI refused or got no answer for gets no reason in brackets: its own words follow as a sentence.
    lines.push(`Not done: ${open.slice(0, 4).map((t) => (orqestraRefusal(t) || orqestraFailure(t) ? `“${String(t.title).slice(0, 80)}”` : `“${String(t.title).slice(0, 80)}” (${String(why(t)).replace(/\s+/g, ' ').slice(0, 160).replace(/\.$/, '')})`)).join('; ')}${open.length > 4 ? `; and ${open.length - 4} more` : ''}.`);
  }
  if (buildLine) lines.push(buildLine);
  if (testLine || untested) lines.push(testLine || untested);
  const facts = lines.length;
  const stopped = mark && typeof mark === 'object' ? mark.stopped : null;
  const kind = open.find((t) => t.reason?.kind && REASON_HELP[t.reason.kind])?.reason.kind;
  const refusal = open.map(orqestraRefusal).find(Boolean);
  const failure = open.map(orqestraFailure).find(Boolean);
  if (stopped === 'replans') lines.push('I planned two more rounds without finishing it, so I stopped here. Tell me what to change, or ask me to try again.');
  else if (stopped === 'budget') lines.push(REASON_HELP.limit);
  else if (run.needsPerson && run.summary) lines.push(run.summary);
  else if (refusal) lines.push(`${/[.!?]$/.test(refusal) ? refusal : `${refusal}.`} Then ask me to continue; what is finished stays in the project.`);
  else if (failure) lines.push(`${/[.!?]$/.test(failure) ? failure : `${failure}.`} Ask me to continue in a moment; what is finished stays in the project.`);
  else if (kind === 'user_input') lines.push(askLine(open));
  else if (kind) lines.push(REASON_HELP[kind]);
  else if (open.length) lines.push('Ask me to continue, or tell me what to change.');
  // Some parts failed while others only wait for the budget or for usage (main/team/runner.ts finish): both are said,
  // and the waiting ones continue with Resume (PR 712 review).
  const held = run.status === 'failed' && run.pause ? open.filter((t) => t.reason?.kind === 'limit' || t.reason?.kind === 'usage_limit') : [];
  if (held.length) lines.push(`${held.length === 1 ? `“${String(held[0].title).slice(0, 80)}” waits` : `${held.length} parts wait`} for ${run.pause.reason === 'usage' ? 'usage to be available again' : 'more budget'}: Resume continues ${held.length === 1 ? 'it' : 'them'}.${resumeAtText(run.pause) ? ` ${resumeAtText(run.pause)}` : ''}`);
  const tone = open.length ? 'failed' : 'unverified';
  if (!open.length) return { tone, text: lines.join(' ') };
  // The same facts for the card, laid out: one lead line, a row per part, and what to do (TeamRun.jsx RunEnd).
  const action = lines.slice(facts).join(' ');
  const checks = [buildLine, testLine || untested].filter(Boolean);
  return { tone, text: lines.join(' '), view: endView(tasks, { done: done.length + unverified.length, total, checks, action }) };
}

// Who waits for the person: the agents whose parts stopped for an answer, named once.
const askers = (open) => [...new Set(open.filter((t) => t.reason?.kind === 'user_input').map((t) => t.reason.agentName).filter(Boolean))];
function askLine(open) {
  const who = askers(open);
  const waiting = open.filter((t) => t.reason?.kind === 'dependency' || ['waiting', 'queued'].includes(t.status)).length;
  const lead = who.length ? `${plainList(who)} ${who.length === 1 ? 'needs' : 'need'} an answer from you in this chat.` : 'An agent needs an answer from you in this chat.';
  return `${lead} Answer it and the work continues${waiting ? `, including the ${waiting === 1 ? 'part that waits' : `${waiting} parts that wait`} for it` : ''}.`;
}

// One row per part for the end card: what is finished, what needs the person, and what waits for which part. A part that
// only waits for another one says which, instead of a "Retry that task first" on every row of a chain.
const END_ROWS = 8;
function endView(tasks, { done, total, checks, action }) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const short = (s, n = 60) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
  const firstOpen = (ids) => (ids || []).map((d) => byId.get(d)).find((d) => d && openTask(d));
  const row = (t) => {
    const base = { id: String(t.id), title: String(t.title || t.id) };
    if (t.status === 'done') return { ...base, state: 'done', note: '' };
    if (t.status === 'unverified') return { ...base, state: 'done', note: 'not reviewed' };
    if (t.reason?.kind === 'user_input') return { ...base, state: 'question', note: t.reason.agentName ? `${t.reason.agentName} asks you` : 'needs your answer' };
    const dep = t.reason?.kind === 'dependency' || ['waiting', 'queued'].includes(t.status) ? firstOpen(t.reason?.after?.length ? t.reason.after : t.dependsOn) : null;
    if (dep) return { ...base, state: 'waiting', note: `after “${short(dep.title, 40)}”` };
    if (['waiting', 'queued'].includes(t.status)) return { ...base, state: 'waiting', note: 'not started' };
    if (t.status === 'stopped') return { ...base, state: 'blocked', note: 'stopped' };
    const said = orqestraRefusal(t) || orqestraFailure(t);
    return { ...base, state: t.status === 'failed' ? 'failed' : 'blocked', note: short(said || t.reason?.title || t.note || (t.status === 'failed' ? 'did not pass' : 'blocked'), 90) };
  };
  const rows = tasks.map(row);
  const asking = rows.some((r) => r.state === 'question');
  return {
    lead: `${asking ? 'Waiting for your answer' : 'Not finished'}. ${done} of ${total} parts are done.`,
    asking,
    rows: rows.slice(0, END_ROWS),
    more: Math.max(0, rows.length - END_ROWS),
    checks,
    action,
  };
}

// What happened on GitHub after the run (main/github/publish.ts), in one plain sentence. ask: the person's yes is needed.
export function githubLine(run) {
  const g = run?.github;
  if (!g) return null;
  switch (g.state) {
    case 'committed': return { text: `Committed on ${g.branch} in ${g.repo}.` };
    case 'ask': return { text: `The work is committed on ${g.branch}. Push it to ${g.repo} and open a pull request?`, ask: true };
    case 'pr': return { text: `Opened a pull request in ${g.repo} from ${g.branch}. Review and merge it yourself.`, url: g.url || null };
    case 'refused': return { text: `Not sent to GitHub: ${g.detail.replace(/\.$/, '')}.` };
    default: return null;
  }
}

// The files a run wrote, for the chips under its end message (newest path once).
export function runFiles(run) {
  const seen = new Set();
  const out = [];
  for (const f of [...(run?.files || []), ...(run?.tasks || []).flatMap((t) => t.files || [])]) {
    if (!f?.path || seen.has(f.path)) continue;
    seen.add(f.path);
    out.push(f.path);
  }
  return out;
}

// The plan as a live checklist while the team works, like Claude's to-do list: what is done, what is being worked on and
// by whom, and what waits. The run card shows it only while the run is running; afterwards the end message says how it
// went, and the full list stays under Details.
const CHECK_STATE = { done: 'done', unverified: 'done', working: 'active', reviewing: 'active', waiting_context: 'active', queued: 'waiting', waiting: 'waiting', failed: 'failed', blocked: 'blocked', stopped: 'blocked' };
const checkNote = (t) => {
  if (t.status === 'working') return t.attempt > 1 ? 'fixing' : 'working';
  if (t.status === 'reviewing') return /^Review queued/.test(t.note || '') ? 'review queued' : 'in review';
  if (t.status === 'waiting_context') return 'waiting for context';
  if (t.status === 'queued') return 'agent busy';
  if (t.status === 'unverified') return 'not reviewed';
  if (t.status === 'failed') return 'did not pass';
  if (t.status === 'blocked') return 'blocked';
  return '';
};
// The plan card's route in the customer app: who does a task and who checks it, with the model's name. Retries,
// alternates, billing and the pool of tools stay in Orqestra Dev, where the person runs their own tools (runner.ts preview).
// One builder (solo mode, team-mode.ts) gets one review of the whole job at the end, so that reviewer is named once,
// under the parts (customerFinalCheck), not on every part as if each part were checked on its own.
const SOLO_REVIEW = 'One final review if the changes need it';
const RISK_REVIEW = 'Review depends on the files delivered';
const NO_REVIEW = 'No independent reviewer · work will be unverified';
const named = (name, model) => [String(name || '').trim(), modelLabel(model)].filter(Boolean).join(' · ');
const notesOf = (row) => (Array.isArray(row?.notes) ? row.notes : []);
const checkersOf = (row) => (Array.isArray(row?.reviewers) ? row.reviewers : []).filter((r) => r?.name).map((r) => named(r.name, r.model));
export function customerRoute(row) {
  if (!row || typeof row !== 'object') return { who: null, lines: [] };
  const who = row.assigned ? named(row.assigned, row.worker?.model) : null;
  const notes = notesOf(row);
  const checkers = checkersOf(row);
  if (notes.includes(SOLO_REVIEW) && checkers.length) return { who, lines: [] };
  const unchecked = notes.includes(NO_REVIEW);
  const ifNeeded = notes.includes(RISK_REVIEW) ? ', if the changes need it' : '';
  const lines = checkers.map((c) => `Checked by ${c}${ifNeeded}`);
  if (!lines.length && !unchecked && notes.includes(SOLO_REVIEW)) lines.push('A final review if the changes need it');
  if (!lines.length && !unchecked && ifNeeded) lines.push('Reviewed if the changes need it');
  if (unchecked) lines.push('Not checked by a second AI');
  return { who, lines: [...new Set(lines)] };
}

// The line under a solo plan's parts: who checks the whole job at the end. Null for a team, or before the routing is in.
export function customerFinalCheck(rows) {
  const solo = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object' && notesOf(r).includes(SOLO_REVIEW));
  const names = [...new Set(solo.flatMap(checkersOf))];
  if (!names.length) return null;
  return `${names.join(' and ')} check${names.length === 1 ? 's' : ''} the result at the end, if the changes need it.`;
}

export const CHECKLIST_MAX = 8;
// nameOf: the window's agent names. One it does not know (the window's "an agent no longer in the tree") is left out,
// and the name the run started with is used instead, when there is one.
export function runChecklist(run, nameOf = () => null) {
  const tasks = Array.isArray(run?.tasks) ? run.tasks : [];
  const named = (id) => { const n = id ? nameOf(id) : null; return typeof n === 'string' && n && !/^an agent\b/i.test(n) ? n : null; };
  const rows = tasks.map((t) => {
    const state = CHECK_STATE[t.status] || 'waiting';
    const who = state === 'active' ? named(t.agentId) || t.plannedAgentName || null : null;
    // The model and level of the attempt going on now (the latest unfinished output of this part).
    const now = state === 'active' ? (run.outputs || []).filter((o) => o && o.taskId === t.id && !o.done).sort((a, b) => (b.at || 0) - (a.at || 0))[0] : null;
    const model = liveModel(now)?.text || null;
    // A slow request says what the AI is doing (thinking, running a tool) or that it is checked before it is stopped,
    // so a long think does not look stuck.
    const slow = state === 'active' ? (run.slow || []).filter((x) => x.taskId === t.id && (x.kind === 'review') === (t.status === 'reviewing')).at(-1) : null;
    return { id: String(t.id), title: String(t.title || t.id), state, who, ...(model ? { model } : {}), note: slow ? slowLine(slow) : checkNote(t), ...(slow ? { slow: true } : {}) };
  });
  return { rows: rows.slice(0, CHECKLIST_MAX), more: Math.max(0, rows.length - CHECKLIST_MAX), done: rows.filter((r) => r.state === 'done').length, total: rows.length };
}

// A plan whose start was refused (the cloud is off, a daily limit): the reason, kept on the plan card until the next
// start, ending with what happens to the plan. Null when nothing was refused.
export function refusedNote(refused) {
  const said = String(refused || '').replace(/\s+/g, ' ').trim().replace(/\s*\(Nothing was started\.\)$/, '');
  return said ? `${said}${/[.!?]$/.test(said) ? '' : '.'} The plan is kept.` : null;
}

// An undone run says so at the top of its card, where "Done" stood, with what Undo put back (main/team/history.ts:
// files restored and files removed). It used to say "Changes undone." under the card's buttons, so the card read as
// two buttons and a line below them.
export function undoneText(undone) {
  const n = (Array.isArray(undone?.restored) ? undone.restored.length : 0) + (Array.isArray(undone?.removed) ? undone.removed.length : 0);
  // Files in the person's folder that changed after the run: Undo leaves them.
  const kept = Array.isArray(undone?.kept) ? undone.kept : [];
  const left = kept.length ? ` Not changed in your folder, because you may have edited ${kept.length === 1 ? 'it' : 'them'} since: ${listOf(kept, 3)}.` : '';
  if (n === 1) return `Undone: 1 file is back as it was before this run.${left}`;
  if (n > 1) return `Undone: ${n} files are back as they were before this run.${left}`;
  return `Changes undone.${left}`;
}
