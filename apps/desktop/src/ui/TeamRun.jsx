// Compact in-chat controls for plans and runs; operational details are shown only on request.
import React, { useEffect, useState } from 'react';
import { ActivityLog, Working } from './Activity.jsx';
import { runFacts } from './reply-facts.mjs';
import { ReplyDetails, WhoLabel } from './ReplyFacts.jsx';
// The notice under a run that did not fully finish: what is done, unverified or open, written by code (never the model's claim).
import { autoStep, creditsStopped, fixedAfterReview, githubLine, runEndMessage, undoneText, unfinishedFiles, addedFiles } from './calm-run.mjs';
import { directReply, elapsed, runUsage, slowText, TEAM_ROLES, textParts, TOOL_NAMES, runNeedsAttention, holderName, requestsText } from './live-chat.mjs';
import { resetText, switchText } from './backup-ui.mjs';
import { errorText } from './teams-ui.mjs';
// The plan as a live checklist while the team works.
import { customerFinalCheck, customerRoute, refusedNote, runChecklist } from './calm-run.mjs';
import { Markdown } from './Markdown.jsx';
// One status per run and per part, the same words everywhere (live-chat.mjs runPhase, taskPhase).
import { PHASE_LABEL, partsLine, runPhase, runStatusText, taskPhase } from './live-chat.mjs';

// Short by default, like Claude and Codex: one line per task, the rest behind "Show more".
function More({ children, label = 'Show more' }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="show-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : label}</button>
    {open && <div className="show-more-body">{children}</div>}
  </>;
}

// Phase 7.1: a review waiting for a free reviewer (the runner's note) is shown as queued, not as in review.
const queuedReview = (t) => t.status === 'reviewing' && /^Review queued/.test(t.note || '');

// Live Sync phase 3: what the shared task register said about this plan before it is assigned
// (main/teams/task-registry.ts). blocked: a teammate holds a file, so the plan waits or changes;
// warn: a file or work area overlaps a teammate's planned or active task, for a person to review.
function Coordination({ coordination, onRecheck, onReplan }) {
  if (!coordination) return null;
  if (coordination.checking && !coordination.result) return <div className="plan-coord" role="status">Checking your team's planned and active work…</div>;
  const r = coordination.result;
  if (!r || r.kind === 'solo') return null;
  // Checking again happens by itself (on every change in the team's register and every 30 s while waiting); the
  // button is only a quiet way to do it now.
  const recheck = onRecheck && <button type="button" className="show-more" disabled={coordination.checking} onClick={onRecheck}>{coordination.checking ? 'Checking…' : 'Check now'}</button>;
  if (r.kind === 'clear') return <div className="plan-coord plan-coord-clear" role="status">No overlap with your team's planned or active work.</div>;
  if (r.kind === 'unavailable' || r.kind === 'not_allowed') return <div className="plan-coord plan-coord-warn" role="status"><p>{r.message}</p>{r.kind === 'unavailable' && <div className="plan-coord-actions">{recheck}</div>}</div>;
  const theirs = (xs) => [...new Set(xs.map((o) => o.theirs.replace(/^(folder|product):/, '')))].join(', ');
  // Waiting for your own earlier run is an ordinary queue that clears by itself, not a conflict: amber and quiet, not red.
  const ownWait = r.kind === 'blocked' && (r.blocking || []).length > 0 && r.blocking.every((b) => b.yours);
  return (
    <div className={`plan-coord ${r.kind === 'blocked' && !ownWait ? 'plan-coord-blocked' : 'plan-coord-warn'}`} role={ownWait ? 'status' : 'alert'}>
      <strong>{r.kind === 'blocked' ? `Waits for ${[...new Set((r.blocking || []).map(holderName).filter(Boolean))].join(' and ') || 'a teammate'} · starts by itself when the files are free` : 'Shares an area with your team · each file is reserved when it starts, so nobody writes the same file'}</strong>
      <ul>
        {(r.blocking || []).map((b, i) => <li key={`b-${i}`}><span className="plan-coord-kind">Reserved</span> {theirs(b.overlaps)} · <strong>{b.yours ? 'you' : b.name}</strong>, “{b.task || 'a team run'}”{b.branch ? ` on ${b.branch}` : ''}{b.tasks?.length ? <small> Needed by {b.tasks.map((t) => `“${t.title}”`).join(', ')}</small> : null}</li>)}
        {(r.warnings || []).map((w, i) => <li key={`w-${i}`}><span className="plan-coord-kind">{w.kind === 'file' ? 'Same file' : 'Same area'}</span> {theirs(w.overlaps)} · <strong>{w.other.yours ? 'you' : w.other.name}</strong>, “{w.other.title || 'a task'}” ({w.other.status === 'active' ? 'working' : w.other.status})<small> Your task “{w.taskTitle}”</small></li>)}
      </ul>
      <p className="plan-coord-advice">{r.kind === 'blocked' ? (ownWait ? 'Tasks that do not need these files start now. Your own earlier run holds these files: let it finish, or stop it.' : 'Tasks that do not need these files start now. You do not need to ask your teammate or attach anything: their files are in the shared workspace.') : 'With Start automatically on, it starts now.'}</p>
      <div className="plan-coord-actions">{recheck}{onReplan && <button type="button" className="shell-button" onClick={onReplan}>{r.kind === 'blocked' ? 'Ask the Manager to plan around them' : 'Ask the Manager to split the work'}</button>}</div>
    </div>
  );
}

// A part of a started plan that waits for a teammate's files (App.jsx, splitForCoordination): what waits, for whom, and
// that it starts by itself.
function Queued({ queued }) {
  if (!queued?.plan?.tasks?.length) return null;
  const n = queued.plan.tasks.length;
  const who = (queued.waitingFor || []).join(' and ') || 'a teammate';
  if (queued.started) return <div className="plan-coord plan-coord-clear" role="status">The {n === 1 ? 'task' : `${n} tasks`} that waited for {who} started when the files were free.</div>;
  if ((queued.tries || 0) >= 3) return <div className="plan-coord plan-coord-warn" role="status">{n === 1 ? 'One task' : `${n} tasks`} waiting for {who} could not start. Ask the Manager to plan them again.</div>;
  return (
    <div className="plan-coord plan-coord-warn" role="status">
      <strong>{n === 1 ? '1 task waits' : `${n} tasks wait`} for {who}</strong>
      <p className="plan-coord-advice">{queued.plan.tasks.map((t) => t.title).join(', ')}. {n === 1 ? 'It starts' : 'They start'} by itself when the files are free and this run is done.</p>
    </div>
  );
}

// Tasks that bring in features the person did not ask for (main/team/scope.ts): named on the card, and the plan does not
// start by itself. The person starts it anyway or asks the Manager to plan without them.
function NotAsked({ groups, onReplan }) {
  return (
    <div className="plan-coord plan-coord-warn plan-not-asked" role="status">
      <strong>Not asked for</strong>
      <ul>{groups.map((g) => <li key={g.category}>{g.label} · {g.tasks.map((t) => `task ${t.id}`).join(', ')}<small> {g.tasks.map((t) => `“${t.title}”`).join(', ')}</small></li>)}</ul>
      <p className="plan-coord-advice">Your request does not mention this, so the plan waits for you.</p>
      {onReplan && <div className="plan-coord-actions"><button type="button" className="shell-button" onClick={onReplan}>Plan without it</button></div>}
    </div>
  );
}

// An instruction the app sent to the Manager by itself: one quiet line, with the full text behind it.
export function AutoStep({ m, Icon }) {
  const step = autoStep(m);
  if (!step) return null;
  return <details className="auto-step">
    <summary><Icon name={step.icon} size={14} /><span>{step.text}</span><Icon name="chevron" size={12} className="auto-step-chevron" /></summary>
    <div className="auto-step-text">{m.text}</div>
  </details>;
}

// Why a plan cannot start when no agent can do its work: the team needs an AI that can work on this computer (an API
// key answers in the chat, and does team work only when an agent in the tree is given it), or Orqestra AI.
export const noTeamText = (customer = false, codexOnly = false) => customer
  ? 'The team works through Orqestra AI, and it is not available right now. Check it under Plan and usage.'
  : codexOnly
    ? 'Codex only is on, and Codex cannot work on this computer right now. Turn Codex only off, or check Codex under AI accounts.'
    : 'The team works through an AI subscription on this computer: Claude, ChatGPT, Gemini, Copilot or Kimi. An API key answers in the chat; to let the team use one, give it to an agent in the tree.';

export function PlanCard({ preview, codexOnly, onCodexOnly, maxQuality = false, onMaxQuality = null, plan, assignments, startedRunId, busy, onStart, onTree, plannedBy, summary, autoStart = false, onAutoStart, coordination = null, onRecheck, onReplan, kept = [], queued = null, customer = false, refused = null, noTeam = false, onAccounts = null, scope = [], onScopeReplan = null }) {
  // Roles the app cannot create (only the plan's team roles are made automatically) and no agent has.
  const missing = [...new Set(assignments.filter((t) => !t.agent && !TEAM_ROLES.includes(t.role)).map((t) => t.role))];
  const [routing, setRouting] = useState([]);
  const key = JSON.stringify(preview);
  useEffect(() => {
    // Without an agent the preview can only refuse ("Invalid team."): the card says why instead (noTeamText).
    if (startedRunId || noTeam || !window.orqestra?.team?.preview) return;
    let active = true;
    setRouting(null);
    window.orqestra.team.preview(preview).then(rows => { if (active) setRouting(rows); })
      // A refused preview reads as its own sentence, without Electron's "Error invoking remote method" in front.
      .catch(e => { if (active) setRouting([{problem: errorText(e)}]); });
    return () => { active = false; };
  }, [key, startedRunId, busy, noTeam]);
  // Max quality (main/team/best-of.ts): offered only when the team can build twice on two AIs with tools; otherwise the
  // switch is off with the plain reason.
  const [quality, setQuality] = useState(null);
  useEffect(() => {
    if (startedRunId || noTeam || !onMaxQuality || !window.orqestra?.team?.maxQuality) return;
    let active = true;
    window.orqestra.team.maxQuality(preview).then((r) => { if (active) setQuality(r); }).catch(() => { if (active) setQuality(null); });
    return () => { active = false; };
  }, [key, startedRunId, noTeam, Boolean(onMaxQuality)]);
  const [details, setDetails] = useState(false);
  const inTeam = (name) => (plan.team || []).some((m) => m.name.toLowerCase() === String(name).toLowerCase());
  const who = (t) => (t.planned && inTeam(t.planned) ? t.planned : t.agent?.name || t.planned || (plan.team || []).find((m) => m.role === t.role)?.name || t.role);
  const coord = coordination?.result?.kind;
  return (
    <div className="plan-card chat-work-inline" role="group" aria-label="Plan">
      {!startedRunId && <div className="plan-head"><strong>{plan.goal}</strong></div>}
      {(!startedRunId || details) && <div className="chat-work-details">
      {plannedBy && <small className="plan-agent">Plan by {plannedBy}</small>}
      {startedRunId && <p className="plan-agent">{plan.goal}</p>}
      <ol className="plan-tasks">
        {assignments.map((t) => {
          const row = routing?.find(r => r.id === t.id);
          // The customer app: the agent and its model, and who checks the work; Orqestra Dev: the whole route.
          const shown = customer ? customerRoute(row) : { who: row?.assigned, lines: row?.routes };
          return <li key={t.id} className="plan-task">
            <div className="plan-task-main"><strong>{t.title}</strong><span className="plan-agent">{shown.who || who(t)}</span></div>
            {shown.lines?.map(line => <div key={line} className="plan-task-goal">{line}</div>)}
            {details && <div className="plan-task-goal">{t.goal}</div>}
          </li>;
        })}
      </ol>
      {customer && customerFinalCheck(routing) && <p className="plan-final-check">{customerFinalCheck(routing)}</p>}
      {kept.length > 0 && <p className="plan-kept" role="note">Kept from the earlier run, so nothing is left out: {kept.join(', ')}.</p>}
      </div>}
      {!startedRunId && (coord !== 'clear' && coord !== 'solo' || details) && <Coordination coordination={coordination} onRecheck={onRecheck} onReplan={onReplan}/>}
      {startedRunId && <Queued queued={queued}/>}
      {!startedRunId && scope?.length > 0 && <NotAsked groups={scope} onReplan={onScopeReplan}/>}
      {!startedRunId && routing?.filter(r => r.problem).map(r => <p role="alert" key={r.id || 'problem'}>{r.problem}</p>)}
      {!startedRunId && quality && (maxQuality || details) && <p className="plan-coord-advice" role="status">{quality.available && !quality.reason ? (maxQuality ? `Max quality: ${quality.builds.join(' and ')} build it separately and a judge keeps the better one. ${quality.estimate}` : quality.estimate) : quality.reason}</p>}
      {!startedRunId && busy && <p className="plan-coord-advice" role="status">You can start this plan when the current work is done.</p>}
      {/* The last start was refused (the cloud is off, a limit): why, until the next start. */}
      {!startedRunId && refusedNote(refused) && <div className="plan-coord plan-coord-warn" role="status"><strong>Not started</strong><p className="plan-coord-advice">{refusedNote(refused)}</p></div>}
      {!startedRunId && noTeam && <div className="plan-coord plan-coord-warn plan-no-team" role="status"><strong>No AI for the team yet</strong><p className="plan-coord-advice">{noTeamText(customer, codexOnly)}</p>{onAccounts && <button type="button" className="shell-button" onClick={onAccounts}>{customer ? 'Open Plan and usage' : 'Open AI accounts'}</button>}</div>}
      <div className="plan-actions">
        <button type="button" className="show-more" aria-expanded={details} onClick={() => setDetails(!details)}>{details ? 'Hide plan' : 'Plan'}</button>
        {onAutoStart && !startedRunId && <label className="plan-auto" title="Plans in this project start as soon as they are made"><input type="checkbox" checked={autoStart} onChange={(e) => onAutoStart(e.target.checked)}/> Start automatically</label>}
        {!startedRunId && onMaxQuality && quality && <label className="plan-auto" title={quality.available ? 'Two AIs build it separately and the better result is kept (about twice the usage)' : quality.reason || ''}><input type="checkbox" disabled={!quality.available} checked={Boolean(maxQuality && quality.available)} onChange={(e) => onMaxQuality(e.target.checked)}/> Max quality</label>}
        {!startedRunId && onCodexOnly && <label className="plan-auto" style={{marginRight:0,marginLeft:'auto'}}><input type="checkbox" checked={codexOnly} onChange={e => onCodexOnly(e.target.checked)}/> Codex only</label>}
        {!startedRunId && !noTeam && missing.length > 0 && <button type="button" className="shell-button" onClick={onTree}>Set up {missing.join(', ')}</button>}
        {!startedRunId && <button type="button" className="shell-button primary" disabled={busy || noTeam || !routing || routing.some(r => r.problem) || missing.length > 0 || coord === 'blocked'} onClick={onStart}>{coord === 'blocked' ? 'Waiting for files' : coord === 'warn' || scope?.length > 0 ? 'Start anyway' : refusedNote(refused) ? 'Try again' : 'Start'}</button>}
      </div>
    </div>
  );
}

// Tokens per agent and for the whole run, including planning (Stage 3).
function UsageDetails({ run }) {
  const u = runUsage(run);
  if (!u || !u.calls) return null;
  return (
    <details className="team-usage">
      <summary>Usage: {u.total} · {u.calls} call{u.calls === 1 ? '' : 's'}{u.retries ? ` · ${u.retries} retr${u.retries === 1 ? 'y' : 'ies'}` : ''}{u.contextRequests ? ` · ${u.contextRequests} context request${u.contextRequests === 1 ? '' : 's'}` : ''}</summary>
      <ul>
        {u.rows.map((r) => <li key={r.label}><span>{r.label}</span><small>{r.calls} call{r.calls === 1 ? '' : 's'}{r.kinds ? ` (${r.kinds})` : ''} · {r.text}</small></li>)}
      </ul>
      {u.partial && <p className="team-usage-note">Partial: some calls did not report their tokens, so the totals leave them out.</p>}
    </details>
  );
}

const TOOL_NAME = TOOL_NAMES;

// The run's models under its card, like a chat reply: "Orqestra AI · 3 models · 4 agents", which opens who planned,
// worked and reviewed, from the runner's real calls.
function RunWho({ run }) {
  const [open, setOpen] = React.useState(false);
  const facts = runFacts(run);
  if (!facts?.label || !facts.sections.length) return null;
  return <div className="run-who">
    <button type="button" className="message-who message-who-button" aria-expanded={open} title="Who did this work: models, roles, levels, tokens, cost and time" onClick={() => setOpen((v) => !v)}><WhoLabel label={facts.label}/></button>
    {open && <ReplyDetails facts={facts} title="Who did this work" />}
  </div>;
}

const CHECK_LABEL = { passed: 'Passed', failed: 'Failed', blocked: 'Blocked', not_run: 'Not run' };

// Phase 7: the run's changes checked together (imports between the files), one line on the card.
function IntegrationLine({ integration }) {
  if (!integration || integration.state === 'not_run') return null;
  return <p className={`team-integration check-${integration.state}`} role="status">
    <strong>Integration check: {CHECK_LABEL[integration.state]}</strong> · {integration.note}
    {integration.problems.length > 0 && <small className="team-problems"> {integration.problems.slice(0, 2).join(' · ')}</small>}
  </p>;
}

// Phase 7: the run's detailed log (main/access ChangeLedger, through access:run-details), opened on request in this
// project's window only. Each task's verification (passed, failed, blocked, not run), and every agent answer and
// request with its tokens. It is shown here for the person; it is never sent to the Manager.
export function RunDetails({ load, nameOf }) {
  const [state, setState] = useState({ open: false, data: null, error: null });
  const open = async () => {
    if (state.open) { setState((s) => ({ ...s, open: false })); return; }
    setState({ open: true, data: null, error: null });
    try { setState({ open: true, data: await load(), error: null }); } catch (e) { setState({ open: true, data: null, error: String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }); }
  };
  const results = Object.entries(state.data?.results || {}).filter(([id]) => id !== 'integration');
  const answers = (state.data?.details || []).filter((d) => !String(d.kind).startsWith('usage:'));
  const usage = (state.data?.details || []).filter((d) => String(d.kind).startsWith('usage:'));
  return <div className="run-details">
    <button type="button" className="show-more" aria-expanded={state.open} onClick={open}>{state.open ? 'Hide detailed log' : 'Detailed log'}</button>
    {state.open && <div className="show-more-body run-details-body">
      {!state.data && !state.error && <small>Loading…</small>}
      {state.error && <small className="team-problems">{state.error}</small>}
      {state.data && <>
        {state.data.results?.integration && <p className="team-skills">Integration check: {CHECK_LABEL[state.data.results.integration.state] || state.data.results.integration.state} · {state.data.results.integration.note}</p>}
        {results.map(([id, r]) => <div key={id} className="run-details-task">
          <strong>{id} · {r.status}</strong>{r.summary ? <small> {r.summary}</small> : null}
          <ul>{(r.verification || []).map((v, i) => <li key={i} className={`check-${v.state}`}><span className="run-details-state">{CHECK_LABEL[v.state] || v.state}</span> {v.check}</li>)}</ul>
        </div>)}
        {answers.length > 0 && <details><summary>{answers.length} agent answer{answers.length === 1 ? '' : 's'}</summary>
          <ol className="run-details-log">{answers.map((d, i) => <li key={i}><small>{d.taskId} · {d.kind} · {nameOf ? nameOf(d.agent) || d.agent : d.agent}{d.attempt ? ` · attempt ${d.attempt}` : ''} · {d.outcome}</small><pre>{d.text}</pre></li>)}</ol>
        </details>}
        {usage.length > 0 && <details><summary>{usage.length} request{usage.length === 1 ? '' : 's'} with tokens</summary>
          <ul className="run-details-log">{usage.map((d, i) => <li key={i}><small>{d.taskId} · {d.kind.slice(6)} · {d.agent}{d.tool ? ` · ${TOOL_NAME[d.tool] || d.tool}` : ''}{d.model ? ` · ${d.model}` : ''} · {d.outcome} · in {d.tokens?.input ?? '–'}{d.tokens?.cached != null ? ` (cached ${d.tokens.cached})` : ''} / out {d.tokens?.output ?? '–'}{d.timing ? ` · first output ${d.timing.firstOutputMs != null ? `${(d.timing.firstOutputMs / 1000).toFixed(1)} s` : '–'}, total ${(d.timing.durationMs / 1000).toFixed(1)} s${d.timing.queueMs ? `, queued ${(d.timing.queueMs / 1000).toFixed(1)} s` : ''}` : ''}</small></li>)}</ul>
        </details>}
        {!results.length && !answers.length && <small>Nothing logged for this run yet.</small>}
      </>}
    </div>}
  </div>;
}

// Why a failed or blocked task stopped (main/team/recovery.ts). Runs saved before reasons existed
// get one from the task's note, so they still show what the app saw and offer the Manager's help.
export function taskReason(t) {
  if (t.reason) return t.reason;
  if (!['failed', 'blocked'].includes(t.status)) return null;
  if (t.note === 'An earlier task it needs did not finish.') return { kind: 'dependency', title: 'Waiting for an earlier task to pass. Retry that task first.', detail: t.note };
  if (t.review && !t.review.approved && t.review.problems?.length) return { kind: 'review_rejected', title: 'The reviewer did not approve the work.', detail: t.review.problems.join(' '), findings: t.review.problems };
  return { kind: 'unknown', title: t.note || 'The task did not finish, and the app recorded no reason.', detail: t.note || 'No details were recorded.' };
}

// What helps next for each reason, and whether Retry needs something first. `recovery` comes from App:
// providerReady(tool), onSignIn(tool), onRecheck(), onConfigure(agentId, role), onRetry(taskId) → result,
// onTellManager(text), onAccess(), busy (a retry is being checked or started).
function TaskRecovery({ run, task, reason, nameOf, recovery, onReplan }) {
  const [open, setOpen] = useState(null);
  const [check, setCheck] = useState(null);
  const [pending, setPending] = useState(false);
  const shown = check?.reason || reason;
  const kind = shown.kind;
  const [choices, setChoices] = useState(null);
  const request = JSON.stringify(recovery?.routeRequest);
  useEffect(() => {
    if (kind !== 'usage_limit' || !request || !window.orqestra?.team?.suggestions) return;
    let active = true;
    setChoices([]);
    window.orqestra.team.suggestions({...JSON.parse(request),taskId:task.id})
      .then(rows => { if (active) setChoices(rows); }).catch(() => {});
    return () => { active = false; };
  }, [kind, request, task.id, run.status]);
  const suggestions = choices ?? shown.suggestions;
  // A signed-out tool: check it again now, so "ready" is never based on an earlier status.
  useEffect(() => { if (kind === 'signed_out') recovery?.onRecheck?.(); }, [kind]);
  const providerReady = shown.provider ? recovery?.providerReady?.(shown.provider) : true;
  const canRetry = Boolean(recovery?.onRetry) && kind !== 'dependency' && run.status !== 'running' && !recovery?.busy && !pending && !(kind === 'signed_out' && !providerReady);
  const retry = async (opts) => {
    if (!canRetry) return;
    setPending(true);
    setCheck(null);
    try {
      const r = await recovery.onRetry(task.id, opts && opts.switchTo ? opts : undefined);
      if (r && r.ok === false) setCheck({ reason: r.reason || { kind: 'unknown', title: r.message || 'The retry did not start.', detail: r.message || '' } });
    } catch (e) {
      setCheck({ error: String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    } finally {
      setPending(false);
    }
  };
  const tool = shown.provider ? TOOL_NAME[shown.provider] || shown.provider : null;
  const button = (label, onClick, primary = false, disabled = false) => <button type="button" className={`shell-button ${primary ? 'primary' : ''}`} disabled={disabled} onClick={onClick}>{label}</button>;
  const retryLabel = pending ? 'Checking…' : kind === 'review_rejected' ? 'Retry task' : 'Retry';
  const computerNeed = (shown.needs || []).some((n) => /computer access|read access|granted folder|approved check/i.test(n)) || /computer access|read access/i.test(shown.detail || '');
  return (
    <div className={`task-recovery reason-${kind}`} role="group" aria-label={`What happened to ${task.title}`}>
      {kind !== 'usage_limit' && <p className="recovery-title">{check?.reason && check.reason !== reason ? <strong>Not retried: </strong> : null}{shown.title}</p>}
      {/* What the reviewer asked for, without a click: the first finding, the rest under See findings. */}
      {kind === 'review_rejected' && open !== 'findings' && shown.findings?.length > 0 && <p className="recovery-line recovery-finding">{shown.findings[0]}{shown.findings.length > 1 ? ` (+${shown.findings.length - 1} more)` : ''}</p>}
      {kind === 'signed_out' && <p className="recovery-line">{providerReady ? `${tool} is ready now. Retry to continue.` : `Sign in to ${tool}, then come back here.`}</p>}
      {kind === 'usage_limit' && <div className="recovery-line">
        <strong>{tool} · Out of usage</strong> {resetText(shown.resetsAt)}
        <p>Switch this task to an available agent to continue. Finished work is kept.</p>
        {suggestions?.length ? <><strong>Switch agent</strong>{suggestions.map(s => <div key={s.id}><button className="shell-button" disabled={!canRetry} onClick={() => retry({switchTo:s.id})}>{s.label}</button></div>)}</> :
          <p>No eligible replacement. Connect an agent with the required permissions and available usage under this run’s provider settings.</p>}
      </div>}
      {kind === 'access' && shown.needs?.length > 0 && <p className="recovery-line">{shown.needs[0]}</p>}
      {kind === 'needs_context' && shown.needs?.length > 0 && <div className="recovery-needs"><span>What is needed from you or the Manager:</span><ul>{shown.needs.map((n) => <li key={n}>{n}</li>)}</ul></div>}
      {kind === 'dependency' && <p className="recovery-line">Nothing to do here: it runs once {shown.after?.length ? shown.after.map((id) => `“${run.tasks.find((x) => x.id === id)?.title || id}”`).join(', ') : 'the tasks before it'} pass{shown.after?.length === 1 ? 'es' : ''}.</p>}
      {open === 'conflict' && kind === 'reservation' && <div className="recovery-panel">
        {shown.conflicts?.length ? <ul>{shown.conflicts.map((c, i) => <li key={`${c.name}-${i}`}><strong>{c.name}</strong> is working on “{c.task || 'a team run'}”{c.branch ? ` on branch ${c.branch}` : ''}.<br/><small>Their reservation: {[...new Set(c.overlaps.map((o) => o.theirs))].join(', ')} · overlaps your {[...new Set(c.overlaps.map((o) => o.yours))].join(', ')}</small></li>)}</ul>
          : <p>No teammate details were reported. {shown.detail}</p>}
        <p className="recovery-line">Retry checks the reservation again and starts only when it is free. To work on other files instead, ask the Manager to change the plan.</p>
      </div>}
      {open === 'findings' && kind === 'review_rejected' && <div className="recovery-panel">
        <p><strong>{shown.reviewer || 'The reviewer'}</strong> asked for:</p>
        <ul>{(shown.findings || []).map((f) => <li key={f}>{f}</li>)}</ul>
        <p className="recovery-line">Retry task sends these findings and the last version to {shown.agentName || 'the agent'}, and the result is reviewed again.</p>
      </div>}
      {check?.error && <div className="setup-error" role="alert"><span>{check.error}</span></div>}
      <div className="recovery-actions">
        {kind === 'signed_out' && !providerReady && recovery?.onSignIn && button(`Sign in to ${tool}`, () => recovery.onSignIn(shown.provider), true)}
        {kind === 'signed_out' && recovery?.onRecheck && button('Check again', () => recovery.onRecheck())}
        {kind === 'usage_limit' && recovery?.onSignIn && button('See usage', () => recovery.onSignIn(shown.provider))}
        {['agent_missing', 'model_unavailable'].includes(kind) && recovery?.onConfigure && button(shown.agentId ? `Configure ${shown.agentName || nameOf?.(shown.agentId) || 'agent'}` : 'Configure agent', () => recovery.onConfigure(shown.agentId || null, shown.role || task.role), true)}
        {kind === 'reservation' && button(open === 'conflict' ? 'Hide conflict' : 'View conflict', () => setOpen(open === 'conflict' ? null : 'conflict'), true)}
        {kind === 'review_rejected' && button(open === 'findings' ? 'Hide findings' : 'See findings', () => setOpen(open === 'findings' ? null : 'findings'), true)}
        {kind === 'needs_context' && recovery?.onTellManager && button('Answer the Manager', () => recovery.onTellManager(`For the task “${task.title}”: ${(shown.needs || []).join(' ')}\n\nHere is what you need: `), true)}
        {(kind === 'access' || (kind === 'needs_context' && computerNeed)) && recovery?.onAccess && button('Open Computer access', () => recovery.onAccess(), kind === 'access')}
        {kind !== 'dependency' && recovery?.onRetry && button(kind === "usage_limit" ? "Retry after reset" : retryLabel, retry, false, !canRetry)}
        {['unknown', 'reservation', 'needs_context', 'limit'].includes(kind) && onReplan && button(kind === 'unknown' ? 'Ask the Manager to fix it' : 'Ask the Manager to change the plan', onReplan)}
      </div>
      {(shown.detail || check?.error) && <details className="recovery-details"><summary>Technical details</summary><pre>{[shown.detail, shown.agentName ? `Agent: ${shown.agentName}` : '', shown.model ? `Model: ${shown.model}` : '', shown.provider ? `Tool: ${tool}` : ''].filter(Boolean).join('\n')}</pre></details>}
    </div>
  );
}

// The plan as a live checklist while the team works (calm-run.mjs): done, in progress (and by whom), waiting.
const CHECK_WORD = { done: 'Done', active: 'In progress', waiting: 'Waiting', failed: 'Did not pass', blocked: 'Blocked', question: 'Needs your answer' };
const RC_MARK = {
  done: <svg viewBox="0 0 16 16" width="14" height="14"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>,
  failed: <svg viewBox="0 0 16 16" width="14" height="14"><path d="m4.5 4.5 7 7m0-7-7 7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>,
  question: <svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6"/><path d="M6.4 6.3a1.7 1.7 0 1 1 2.4 1.5c-.5.3-.8.6-.8 1.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/><circle cx="8" cy="11.2" r=".9" fill="currentColor"/></svg>,
};
function ChecklistRow({ r }) {
  const meta = [r.who, r.model, r.note].filter(Boolean).join(' · ');
  return (
    <li className={`rc-item rc-${r.state}`}>
      <span className="rc-mark" aria-hidden="true">{RC_MARK[r.state] || (r.state === 'active' ? <i className="rc-spin"/> : <i className="rc-dot"/>)}</span>
      <span className="rc-title">{r.title}</span>
      <span className="rc-sr">{CHECK_WORD[r.state]}</span>
      {meta && <span className="rc-meta" title={meta}>{meta}</span>}
    </li>
  );
}
function RunChecklist({ run, nameOf }) {
  const list = runChecklist(run, nameOf);
  if (list.total < 2) return null;
  return (
    <div className="run-checklist" role="group" aria-label={`Plan: ${list.done} of ${list.total} parts done`}>
      <ul>{list.rows.map((r) => <ChecklistRow key={r.id} r={r} />)}</ul>
      {list.more > 0 && <p className="rc-more">and {list.more} more under Details</p>}
    </div>
  );
}

// A run that needs the person, laid out instead of one long sentence (calm-run.mjs endView): the state in one line,
// each part with what it waits for, and what to do. Waiting for an answer reads as a question, not as a failure.
function RunEnd({ end, fallback }) {
  const v = end?.view;
  if (!v) return <p className="chat-work-notice" role="status">{end?.text || fallback}</p>;
  return (
    <div className={`run-end${v.asking ? ' is-asking' : ''}`} role="status">
      <p className="run-end-lead">{v.lead}</p>
      <ul className="run-checklist run-end-parts">{v.rows.map((r) => <ChecklistRow key={r.id} r={r} />)}</ul>
      {v.more > 0 && <p className="rc-more">and {v.more} more under Details</p>}
      {v.checks.map((c) => <p key={c} className="run-end-check">{c}</p>)}
      {v.action && <p className="run-end-action">{v.action}</p>}
    </div>
  );
}

// A run where everything was written, reviewed and (when the engine could check it) connected says so, instead of the checklist just disappearing.
// When part of its plan still waits (rest), it says that its part is finished and what the plan still waits for.
function RunDone({ run, rest, published }) {
  const end = runEndMessage(run, { rest, published });
  if (end?.tone === 'partial' || end?.tone === 'implemented') return <p className="chat-work-notice run-done run-partial" role="status"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" strokeWidth="1.6"/><path d="M8 4.9V8l2.1 1.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>{end.text}</p>;
  if (end?.tone !== 'done') return null;
  return <p className="chat-work-notice run-done" role="status"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>{end.text}</p>;
}

// `changes` is { pending, current } for this run (main/access): files it delivered that wait to be
// applied, and how many of them this run's review could still apply.
export function TeamRunCard({ run, nameOf, onPause, onGithubApprove, onOpenLink, onOpenFolder, onReplan, onPreview, onUndo, onFinish, onDetails, onUsage = null, changes, recovery, localOnly = null, toolOf = () => null, rest = null, published = false, onExportReport = null }) {
  const running = run.status === 'running';
  const attention = runNeedsAttention(run);
  // Automatic recovery already sent what is left to the Manager (the end message says another round is planned),
  // so the card offers no second way to ask for the same thing.
  const handled = run.autoReplan === 'sent' || run.autoReplan === 'decision';
  const added = running || run.undone ? null : addedFiles(changes);
  const unfinished = running || run.undone ? null : unfinishedFiles(changes);
  const wroteFiles = changes?.pending > 0 || run.files.length > 0 || run.tasks.some((t) => t.files.length > 0);
  return (
    <div className={`team-card team-${run.status} chat-work-inline`} role="group" aria-label="Team work">
      {running && run.coordination && <p className="plan-coord plan-coord-warn" role="status">{run.coordination.message}</p>}
      {run.direct && <DirectReply run={run} nameOf={nameOf} />}
      {attention && <RunEnd end={runEndMessage(run, { rest })} fallback={run.status === 'failed' ? 'Work did not finish.' : run.status === 'stopped' ? 'Work stopped.' : 'Some work needs attention.'} />}
      <GithubLine run={run} onApprove={onGithubApprove} onOpenLink={onOpenLink}/>
      {running && run.mode?.why && <p className="run-mode" role="note">{run.mode.why}</p>}
      {running && <RunChecklist run={run} nameOf={nameOf} />}
      {!running && !attention && !run.direct && !run.undone && !unfinished && run.status === 'done' && <RunDone run={run} rest={rest} published={published} />}
      {!running && run.undone && <p className="chat-work-notice run-done run-undone" role="status"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M6 3.5 3 6.5l3 3M3.5 6.5H10a3 3 0 0 1 0 6H8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>{undoneText(run.undone)}</p>}
      {!running && localOnly && wroteFiles && <p className="team-integration check-blocked" role="status">{localOnly}</p>}
      {unfinished && <div className="team-integration check-blocked" role="status">
        <p>{unfinished.text}</p>
        <ul>{unfinished.files.slice(0, 8).map((f) => <li key={f.path}><code>{f.path}</code>: {f.why}</li>)}{unfinished.files.length > 8 && <li>and {unfinished.files.length - 8} more</li>}</ul>
      </div>}
      <div className="chat-work-toolbar">
      {running && <Working label={PHASE_LABEL[runPhase(run)]} since={run.startedAt} className="team-working" />}
      <div className="team-foot">
        <span className="team-actions">
          {running && onPause && <button type="button" className="shell-button" onClick={() => onPause(!run.paused)}>{run.paused ? 'Resume' : 'Pause'}</button>}
          {/* The customer app: the Orqestra AI credits ran out during the run. Plan and usage shows what is left and when it fills up. */}
          {!running && onUsage && creditsStopped(run) && <button type="button" className="shell-button" onClick={onUsage}>Plan and usage</button>}
          {(run.status === 'paused' || run.interrupted || (run.status === 'failed' && run.pause)) && !run.undone && recovery?.onResume && <button type="button" className="shell-button" disabled={recovery.busy} onClick={() => { void recovery.onResume(); }}>Resume</button>}
          {run.status === 'failed' && onReplan && !handled && <button type="button" className="shell-button" onClick={onReplan}>Ask the Manager to fix it</button>}
          {/* After Stop: the Manager plans what is left, on top of the files the team already wrote. */}
          {run.status === 'stopped' && onReplan && !handled && !run.undone && <button type="button" className="shell-button" title="Ask the Manager to plan what is left" onClick={onReplan}>Continue</button>}
          {onUndo && !running && !run.undone ? <button type="button" className="shell-button" title="Put the files back as they were before this run" onClick={onUndo}>Undo</button> : null}
          {unfinished && onFinish && run.status === 'done' ? <button type="button" className="shell-button" onClick={onFinish}>{unfinished.needsTeam ? 'Let the team finish' : 'Save to folder'}</button> : null}
          {onPreview ? <button type="button" className="shell-button" onClick={onPreview}>Open preview</button> : null}
          {!onPreview && onOpenFolder && (run.files.length > 0 || run.tasks.some((t) => t.files.length)) ? <button type="button" className="shell-button" onClick={onOpenFolder}>Open folder</button> : null}
        </span>
      </div>
      <details className="chat-work-disclosure">
        <summary>Details</summary>
        <div className="chat-work-details">
          <div className="team-head"><strong>{runStatusText(run).text}</strong>{partsLine(run) ? <span className="team-took">{partsLine(run)}</span> : null}{!running && run.startedAt && run.endedAt ? <span className="team-took">in {elapsed(run.endedAt - run.startedAt)}</span> : null}{requestsText(run) ? <span className="team-took">{requestsText(run)}</span> : null}<span className="team-goal">{run.goal}</span></div>
      <ul className="team-tasks">
        {run.tasks.map((t) => (
          <li key={t.id} className={`team-task task-${t.status}`}>
            <span className={`team-chip chip-${t.status}${queuedReview(t) ? ' chip-queued' : ''}`}>{queuedReview(t) ? 'Review queued' : PHASE_LABEL[taskPhase(t, run)]}</span>
            <div className="team-task-main">
              <strong>{t.title}</strong>
              {(t.agentId || t.plannedAgentId) && <span>{nameOf(t.agentId || t.plannedAgentId)}{((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId)) ? ` · ${TOOL_NAME[((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId))] || ((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId))}` : ''}</span>}
              {(t.note || t.files.length > 0 || t.brief?.summary || fixedAfterReview(t)) && <More label="Details">
              {t.note && <small className="team-note-full">{t.note}</small>}
              {(t.skills || []).filter((s) => s.loaded.length || s.refused.length).map((s) => <small key={`${s.agentId}-${s.kind}`} className="team-skills">
                {s.kind === 'review' ? 'Review' : 'Work'} · {nameOf(s.agentId)}: {s.loaded.length ? `skills loaded: ${s.loaded.map((x) => x.name).join(', ')}` : 'no skills loaded'}{s.refused.length ? ` · not available to this agent: ${s.refused.join(', ')}` : ''}
              </small>)}
              {t.brief?.summary && <small className="team-brief">{t.brief.summary}{t.brief.unresolved?.length ? ` · Open: ${t.brief.unresolved.slice(0, 2).join('; ')}` : ''}</small>}
              {t.review && !t.review.approved && t.review.problems.length > 0 && <small className="team-problems">Review: {t.review.problems.slice(0, 3).join(' · ')}</small>}
              {fixedAfterReview(t) && <small className="team-brief">Fixed after review: {t.caught.slice(0, 3).join(' · ')}</small>}
              {t.files.length > 0 && <div className="plan-files">{t.files.map((f) => <code key={f.path}>{f.path}</code>)}</div>}
              {((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId)) && <small className="team-skills">Runs on {TOOL_NAME[((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId))] || ((t.status !== 'reviewing' && t.tool) || toolOf(t.agentId || t.plannedAgentId))}{t.attempt > 1 ? ` · attempt ${t.attempt}` : ''}</small>}
              </More>}
              {running && ['working', 'reviewing'].includes(t.status) && (run.slow || []).filter((x) => x.taskId === t.id && (x.kind === 'review') === (t.status === 'reviewing')).slice(-1).map((x) => <p key="slow" className="task-switch task-slow" role="status">{slowText(x)}</p>)}
              {(t.switches || []).map((sw, i) => <p key={`sw-${i}`} className="task-switch" role="status">{switchText(sw)}{resetText(sw.resetsAt) ? ` ${resetText(sw.resetsAt)}` : ''}</p>)}
              {!running && taskReason(t) && <TaskRecovery key={`${t.id}-${run.retriedAt || 0}`} run={run} task={t} reason={taskReason(t)} nameOf={nameOf} recovery={recovery} onReplan={onReplan}/>}
            </div>
          </li>
        ))}
      </ul>
      {added && <p className="team-integration" role="status">{added}</p>}
      {run.summary && <p className="team-summary">{run.summary}</p>}
      {run.bestOf?.line && <p className="team-integration" role="status"><strong>Max quality:</strong> {run.bestOf.line}{!running && run.bestOf.notes.length > 0 && <small className="team-problems"> {run.bestOf.notes.join(' · ')}</small>}</p>}
      {!running && <IntegrationLine integration={run.integration} />}
      {!running && (run.capacity || []).map((c) => <p key={c.kind} className="team-integration check-blocked" role="status"><strong>{c.kind === 'provider' ? 'Provider limit' : c.kind === 'security-review' ? 'Security review' : 'Review capacity'}:</strong> {c.message}</p>)}
      {!running && run.slowCalls > 0 && <p className="team-integration" role="status">{run.slowCalls} request{run.slowCalls === 1 ? ' was' : 's were'} slow to answer (no output for over a minute). See the detailed log for the times.</p>}
      <RunWho run={run} />
      <div className="run-more"><More label="Activity"><ActivityLog run={run} nameOf={nameOf} /><UsageDetails run={run}/></More>{onDetails && !run.direct && <RunDetails load={onDetails} nameOf={nameOf} />}{/* One JSON file with the plan, every call, the reviews and the checks (run-report.mjs), paths and keys taken out. */}{onExportReport && !running && <button type="button" className="show-more" title="Save this run as one JSON file: the plan, every call with its model, level, tokens and time, the reviews and what was checked. Paths and keys are taken out." onClick={onExportReport}>Export run report</button>}</div>
        </div>
      </details>
      </div>
    </div>
  );
}

// Where the run's work went on GitHub (main/github/broker.ts), and the one question level 1 asks.
function GithubLine({ run, onApprove, onOpenLink }) {
  const github = githubLine(run);
  if (!github) return null;
  return <p className="run-github">{github.text}
    {github.ask && onApprove && <button type="button" className="run-github-yes" onClick={onApprove}>Push and open pull request</button>}
    {github.url && onOpenLink && <button type="button" className="run-line-link" onClick={() => onOpenLink(github.url)}>Open pull request</button>}</p>;
}

// A request the user gave one agent directly: who answered, and what it said (files as one line each).
function DirectReply({ run }) {
  const reply = directReply(run);
  if (!reply) return null;
  return <div className="direct-reply"><span className="direct-who">{run.direct.name}{run.direct.quick ? ' · Quick fix' : ''}</span>
    {textParts(reply).map((p, i) => p.type === 'text' ? <div key={i} className="md-body"><Markdown text={p.text} /></div> : p.type === 'file' ? <div key={i} className="agent-file"><code>{p.path}</code><span>{p.lines} {p.lines === 1 ? 'line' : 'lines'}</span></div> : null)}
  </div>;
}

// While the Planner turns the Manager's brief into a plan, and when that did not work.
export function PlannerCard({ planning, brief, onRetry }) {
  if (planning?.status === 'failed') {
    return (
      <div className="plan-card planner-card chat-work-inline" role="alert">
        <p className="chat-work-notice">{planning.error || 'Could not create a plan.'}</p>
        <div className="plan-actions"><button type="button" className="shell-button" onClick={onRetry}>Ask the Planner again</button></div>
      </div>
    );
  }
  return (
    <div className="plan-card planner-card chat-work-inline" role="group" aria-label="Planning">
      <div className="chat-work-toolbar">
        <Working label={planning?.plannerName ? 'Planning' : 'Waiting to plan'} since={planning?.startedAt} className="plan-working" />
      </div>
    </div>
  );
}
