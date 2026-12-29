import { routeLabel } from './live-chat.mjs';
import { isCustomerApp } from './flavor-ui.mjs';
// The parts of the real chat that are shown: the choice of tool, model and effort under the
// message box, and a reply from a real model while it is written and after.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { reader } from './read-aloud.mjs';
import { nextMenuRow, sendsOnEnter } from './shortcuts.mjs';
import { GalleryImage } from './ImageGallery.jsx';
import { Markdown, MarkdownImages } from './Markdown.jsx';
import { OpenAs, looksLikeDocument } from './OpenAs.jsx';
import { stripNotes } from './markdown.mjs';
import { copyText } from './clipboard.mjs';
import { changesLabel, liveLabel, liveTeam, stepImages, stepsLabel } from './work-steps.mjs';
import { failureView } from './live-chat.mjs';
import { CUT_OFF } from './live-chat.mjs';
import { replyView } from './reply-view.mjs';
import { effortLabel, liveStatus, modelLabel, vendorOf } from './reply-facts.mjs';
import { LiveStatus, ReplyDetails, WhoLabel } from './ReplyFacts.jsx';
import { AILogo } from './AddAI.jsx';
import { pickerGroups } from './live-chat.mjs';
import { isModelOff, pickerAgents } from './chat-agents.mjs';
import { answersFor, autoCanAnswer, readyProviders } from './live-chat.mjs';
import { whyNoAnswer } from './live-chat.mjs';
import { creditsOffer, withRefillDay } from './ai-settings.mjs';

// Who answers, as a menu like the model menus of Claude and ChatGPT: Auto or one tool, then the level
// (Auto or one model) and, where the model has it, the effort. Opens upward from the message box.
const TOOL_INFO = {
  auto: 'Picks the tool and the level for each message, and spreads the use over your plans',
  claude: 'Writing, explaining, studying, planning and design',
  codex: 'Code, bugs and technical questions',
  gemini: 'Quick questions, very long texts and the text of PDFs (no pictures). Your Google plan',
  copilot: 'Answers in text, on your GitHub Copilot plan (no pictures)',
  kimi: 'Answers in text, on your Kimi membership (no pictures)',
};
const MODEL_INFO = { default: 'What your plan uses by default', opus: 'Most capable, for hard problems', sonnet: 'Smart and fast, for everyday work', haiku: 'Fastest, for quick answers' };
const modelInfo = (m) => MODEL_INFO[m.id] || (/mini|nano|lite|fast/i.test(m.id) ? 'Fast and light' : m.isDefault ? 'Default for your plan' : '');

export function ChatTargetPicker({ target, statuses, onChange, onAccounts, profiles = [], modelsOff = null, onToggleModel = null, note = null, Icon = null, commercial = false }) {
  const customer = commercial || isCustomerApp(statuses);
  const ready = readyProviders(statuses);
  const groups = pickerGroups(ready);
  const current = ready.find((s) => s.provider === target.provider);
  const model = current?.models.find((m) => m.id === target.model);
  // A saved agent answers (chat-agents.mjs): its row is the choice, not the model it runs on.
  const onAgent = Boolean(target.agentKey);
  const agents = pickerAgents(profiles, groups, statuses, modelsOff);
  // The row the choice belongs to: the model's company, or the family of "Claude → Auto", or the tool itself.
  const chosenGroup = target.provider === 'auto' ? null
    : groups.find((g) => g.provider === target.provider && (model ? g.models.some((m) => m.id === model.id) : g.family ? g.family === target.family : !groups.some((x) => x.provider === g.provider && x.family)));
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(null);
  const box = useRef(null);
  const menu = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { if (view) setView(null); else { if (menu.current?.contains(document.activeElement)) box.current?.querySelector('.picker-button')?.focus(); setOpen(false); } } };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('keydown', key); };
  }, [open, view]);
  // Keyboard: focus goes into the menu when it opens (and when a submenu opens); arrow keys move through its rows.
  useEffect(() => { if (open) menu.current?.querySelector('button:not([disabled])')?.focus(); }, [open, view]);
  const arrows = (e) => {
    const row = nextMenuRow([...(menu.current?.querySelectorAll('button:not([disabled])') || [])], document.activeElement, e.key);
    if (row) { e.preventDefault(); row.focus(); }
  };
  const choose = (next, close = true) => { onChange(next); if (close) { setOpen(false); setView(null); } };
  const unavailable = (statuses || []).filter(t => t.exhausted || t.meteredDisabled);
  const autoOk = autoCanAnswer(statuses);
  if (!unavailable.length && ready.length === 0) {
    // An AI that is installed but signed out says so here too, and opens that AI's sign-in, like the empty chat's card.
    const why = customer ? null : whyNoAnswer(statuses);
    const signIn = why?.reason === 'signIn' ? why.tool : null;
    return <span className="chat-target"><button type="button" className="chat-connect" onClick={() => onAccounts?.(signIn?.provider)}>{customer ? 'Plan and usage' : signIn ? `Sign in to ${signIn.name || 'your AI'}` : 'Connect an AI'}</button></span>;
  }
  const auto = target.provider === 'auto' && !onAgent;
  // The button says what answers: "Auto", "Claude · Auto" or the model's own name ("Claude Sonnet 5.5"), or a saved agent.
  // Orqestra AI on Auto without a company is plain Auto: the person never has to think about "Orqestra AI".
  const plainAuto = !onAgent && (auto || (!chosenGroup && target.model === 'auto' && groups.some((g) => g.provider === target.provider && g.family)));
  const runsOn = target.provider === 'auto' ? 'Auto' : model && target.model !== 'auto' ? [modelLabel(model.id) || model.label, target.effort].filter(Boolean).join(' · ') : `${chosenGroup?.name || current?.name || 'Choose'} · Auto`;
  const label = onAgent ? target.agentName : plainAuto ? 'Auto' : runsOn;
  const logoOf = (g) => vendorOf(g.models[0]?.id || null, g.family ? null : g.provider);
  const Check = ({ on }) => <span className="picker-check" aria-hidden="true">{on ? '✓' : ''}</span>;
  const Robot = () => (Icon ? <Icon name="robot" size={16} className="picker-logo"/> : <span className="picker-logo-blank"/>);
  const inGroup = view ? groups.find((g) => g.key === view) : null;
  const short = (g, m) => { const full = modelLabel(m.id) || m.label; return full.startsWith(`${g.name} `) ? full.slice(g.name.length + 1) : full; };
  // The open row's one model, when it has only one (a local server often has one loaded): Auto is that model.
  const realModels = inGroup ? inGroup.models.filter((m) => m.id !== 'auto' && m.id !== 'default') : [];
  const onlyModel = realModels.length === 1 ? realModels[0] : null;
  // A row that is a whole AI (not one company inside Orqestra AI): turning off its only model takes the AI out of the project.
  const wholeAI = Boolean(inGroup) && inGroup.key === inGroup.provider;
  const AgentRow = ({ row }) => <button type="button" role="menuitemradio" className="picker-agent" aria-checked={target.agentKey === row.key} onClick={() => choose({ ...row.target, agentTool: row.target.agentTool })}>
    <Robot/>
    <span className="picker-text"><strong>{row.name}</strong><small>{row.line}</small>{row.warning && <small className="picker-warning">{row.warning}</small>}</span>
    <Check on={target.agentKey === row.key} />
  </button>;
  const AgentsGroup = ({ rows }) => (rows?.length ? <>
    <div className="picker-line" />
    <div className="picker-heading" role="presentation">Agents</div>
    {rows.map((row) => <AgentRow key={row.key} row={row} />)}
  </> : null);
  return (
    <span className="chat-target" ref={box}>
      {note && <span className="picker-note" role="status">{note}</span>}
      <button type="button" className={`picker-button ${open ? 'is-open' : ''}`} aria-label={`Who answers: ${label}`} aria-haspopup="menu" aria-expanded={open} title={onAgent ? `${target.agentName} · ${model && target.model !== 'auto' ? `${current?.name} · ${runsOn}` : runsOn}` : auto ? TOOL_INFO.auto : undefined} onClick={() => { setOpen(!open); setView(null); }}>
        {onAgent ? <Robot/> : !auto && chosenGroup && logoOf(chosenGroup) && <AILogo id={logoOf(chosenGroup)} size={14} className="picker-logo"/>}
        <span>{label}</span><span className="picker-chevron" aria-hidden="true">⌄</span>
      </button>
      {open && !inGroup && <div className="picker-menu" role="menu" aria-label="Who answers" ref={menu} onKeyDown={arrows}>
        {/* With API keys only, Auto has nothing it may pick (live-chat.mjs: autoCanAnswer): the row says why. */}
        <button type="button" role="menuitemradio" aria-checked={plainAuto} disabled={!autoOk} onClick={() => choose({ provider: 'auto', model: 'auto', effort: null })}>
          {/* Auto has its own mark, so its words line up with the AIs and agents under it. */}
          {Icon ? <Icon name="spark" size={16} className="picker-logo picker-auto"/> : <span className="picker-logo-blank"/>}
          <span className="picker-text" title={TOOL_INFO.auto}><strong>Auto</strong><small>{autoOk ? 'Picks the best AI for each message' : 'Needs an AI plan, not just an API key'}</small></span><Check on={plainAuto} />
        </button>
        {unavailable.map(t => <button key={t.provider} disabled type="button" role="menuitem"><span className="picker-text"><strong>{t.name}</strong><small>{routeLabel(t)}</small></span></button>)}
        {agents.auto.length > 0 && <>
          <div className="picker-heading" role="presentation">Agents <small>Orqestra picks the AI</small></div>
          {agents.auto.map((row) => <AgentRow key={row.key} row={row} />)}
        </>}
        <div className="picker-line" />
        {groups.map((g) => <button type="button" role="menuitem" key={g.key} className="picker-group" onClick={() => setView(g.key)}>
          {logoOf(g) ? <AILogo id={logoOf(g)} size={16} className="picker-logo"/> : <span className="picker-logo-blank"/>}
          <span className="picker-text" title={TOOL_INFO[g.provider] || ''}><strong>{g.name}</strong><small>{routeLabel(ready.find(t=>t.provider===g.provider))}</small></span>
          {!onAgent && chosenGroup?.key === g.key && <Check on />}<span className="picker-more" aria-hidden="true">›</span>
        </button>)}
        {onAccounts && <>
          <div className="picker-line" />
          <button type="button" role="menuitem" className="picker-accounts" onClick={() => { setOpen(false); setView(null); onAccounts(); }}>
            {Icon ? <Icon name="plus" size={16} className="picker-logo"/> : <span className="picker-logo-blank"/>}
            {customer
              ? <span className="picker-text"><strong>Use your own API key</strong><small>Opens Plan and usage</small></span>
              : <span className="picker-text"><strong>Connect another AI</strong><small>Opens AI accounts</small></span>}
          </button>
        </>}
      </div>}
      {open && inGroup && <div className="picker-menu" role="menu" aria-label={inGroup.name} ref={menu} onKeyDown={arrows}>
        <button type="button" className="picker-back" onClick={() => setView(null)}><span aria-hidden="true">‹</span>{inGroup.name}</button>
        {!inGroup.noAuto && <button type="button" role="menuitemradio" aria-checked={!onAgent && chosenGroup?.key === inGroup.key && target.model === 'auto'} onClick={() => choose({ provider: inGroup.provider, model: 'auto', effort: null, ...(inGroup.family ? { family: inGroup.family } : {}) })}>
          <span className="picker-text"><strong>Auto</strong><small>{onlyModel ? `Uses ${short(inGroup, onlyModel)}, its only model` : `The best ${inGroup.name} model for each message`}</small></span><Check on={!onAgent && chosenGroup?.key === inGroup.key && target.model === 'auto'} />
        </button>}
        {inGroup.models.map((m) => {
          const off = Boolean(m.exhausted) || isModelOff(modelsOff, inGroup.provider, m.id);
          const picked = !onAgent && target.provider === inGroup.provider && target.model === m.id;
          // An AI's only model has no switch while it is on: turning it off would only take that AI out of the project.
          const switchable = !m.exhausted && onToggleModel && m.id !== 'default' && m.id !== 'auto' && !(wholeAI && m === onlyModel && !off);
          return <div key={m.id} className={`picker-model-row ${off ? 'is-off' : ''}`}>
            <button type="button" role="menuitemradio" aria-checked={picked} aria-disabled={off || undefined} title={off ? 'Turned off in this project. Turn it on to pick it.' : modelInfo(m) || undefined} onClick={() => { if (!off) choose({ provider: inGroup.provider, model: m.id, effort: null }, !m.efforts.length); }}>
              <span className="picker-text"><strong>{short(inGroup, m)}</strong>{off && <small>{m.exhausted ? routeLabel(current,m.id) : "Off in this project"}</small>}</span><Check on={picked} />
            </button>
            {switchable && <button type="button" role="switch" className="picker-switch" aria-checked={!off} aria-label={`Use ${short(inGroup, m)} in this project`} title={off ? 'Turn on for this project' : 'Turn off for this project'} onClick={() => onToggleModel(inGroup.provider, m.id, off)}><i aria-hidden="true"/></button>}
          </div>;
        })}
        {!onAgent && model && inGroup.models.includes(model) && model.efforts.length > 0 && <div className="picker-effort" role="group" aria-label="Effort">
          <span>Effort</span>
          <button type="button" className={!target.effort ? 'is-on' : ''} onClick={() => onChange({ ...target, effort: null })}>Default</button>
          {model.efforts.map((e) => <button type="button" key={e} className={target.effort === e ? 'is-on' : ''} onClick={() => onChange({ ...target, effort: e })}>{effortLabel(e) || e}</button>)}
        </div>}
        <AgentsGroup rows={agents.byGroup[inGroup.key]} />
      </div>}
    </span>
  );
}

// A picture from the project folder (a screenshot the tool took or looked at): small in the chat, big on click.
function WorkImage({ projectId, path }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let live = true;
    window.orqestra?.chat?.workImage?.(projectId, path).then((url) => { if (live) setSrc(url || null); }).catch(() => {});
    return () => { live = false; };
  }, [projectId, path]);
  if (!src) return null;
  return <GalleryImage className="work-thumb" item={{ kind: 'work', projectId, path, name: path }} src={src}/>;
}

function Thumbs({ projectId, paths }) {
  if (!projectId || !paths.length) return null;
  return <span className="work-thumbs">{paths.map(p => <WorkImage key={p} projectId={projectId} path={p}/>)}</span>;
}

// One run of steps: a quiet line that opens to the list of what it ran, read and changed, with its pictures.
function WorkSteps({ steps, projectId }) {
  return (
    <div className="work-row">
      <details className="work-steps">
        <summary><span>{stepsLabel(steps)}</span><span className="work-steps-chevron" aria-hidden="true">›</span></summary>
        <ul>{steps.map((s, i) => <li key={i}><span className="work-step-verb">{s.verb}</span> {s.detail && <code>{s.detail}</code>}</li>)}</ul>
      </details>
      <Thumbs projectId={projectId} paths={stepImages(steps)} />
    </div>
  );
}

// An agent of several starting or ending: a quiet line with its model, like a sub-agent in Claude Code.
function AgentLine({ agent }) {
  const vendor = agent.model ? vendorOf(agent.model, null) : null;
  const what = agent.state === 'started' ? (modelLabel(agent.model) || agent.model) : agent.state === 'done' ? 'finished' : `stopped (${agent.state})`;
  return (
    <div className={`work-agent is-${agent.state === 'started' || agent.state === 'done' ? agent.state : 'stopped'}`}>
      {vendor ? <AILogo id={vendor} size={13} className="work-agent-logo"/> : <span className="work-agent-dot" aria-hidden="true"/>}
      <span className="work-agent-name">{agent.name}</span>
      <span className="work-agent-what">{what}</span>
    </div>
  );
}

// Several AIs at work at the same time: one live row each, with its model and what it does right now.
function LiveTeam({ team }) {
  if (!team.length) return null;
  const doing = { Ran: 'Running', Read: 'Reading', Edited: 'Editing', Wrote: 'Writing', Deleted: 'Deleting', 'Looked for': 'Looking for', 'Searched for': 'Searching for', Opened: 'Opening', Browsed: 'Browsing' };
  return (
    <div className="live-team" aria-label="Working now">
      {team.map((a) => {
        const vendor = a.model ? vendorOf(a.model, null) : null;
        return (
          <div key={a.id} className="live-team-row">
            <span className="live-spinner" aria-hidden="true"/>
            {vendor && <AILogo id={vendor} size={13} className="work-agent-logo"/>}
            <span className="work-agent-name">{a.name}</span>
            {a.model && <span className="live-team-model">{modelLabel(a.model) || a.model}</span>}
            <span className="live-team-now">{a.now ? <>{doing[a.now.verb] || a.now.verb} {a.now.detail && <code>{a.now.detail}</code>}</> : a.task ? `${a.task}…` : 'Thinking…'}</span>
          </div>
        );
      })}
    </div>
  );
}

// The files that changed, folded like the steps: "Changed 3 files ›".
function WorkChanges({ changes, projectId }) {
  const word = { new: 'New', changed: 'Changed', removed: 'Removed' };
  const images = changes.files.filter((f) => f.change !== 'removed').map((f) => f.path).filter((p) => /\.(png|jpe?g|gif|webp)$/i.test(p)).slice(-4);
  return (
    <div className="work-row">
      <details className="work-steps">
        <summary><span>{changesLabel(changes)}</span><span className="work-steps-chevron" aria-hidden="true">›</span></summary>
        <ul>
          {changes.files.map((f) => <li key={f.path}><span className="work-step-verb">{word[f.change]}</span> <code>{f.path}</code></li>)}
          {changes.more > 0 && <li>and {changes.more} more</li>}
        </ul>
      </details>
      <Thumbs projectId={projectId} paths={images} />
    </div>
  );
}

// Credits used up: what Plan and usage can offer now, read from Orqestra's server once while the card is shown.
function useCreditsOffer(wanted) {
  const api = typeof window !== 'undefined' ? window.orqestra?.capabilities?.orqestraAI : null;
  const [offer, setOffer] = useState(null);
  useEffect(() => {
    if (!wanted || typeof api?.billing !== 'function') return undefined;
    let live = true;
    api.billing(false).then((a) => { if (live && a?.billing) setOffer(creditsOffer(a.billing)); }).catch(() => {});
    return () => { live = false; };
  }, [wanted, api]);
  return offer;
}

function QuotaCard({ notice, Icon, onRetry, onUsage, busy }) {
  const [resume, setResume] = useState(false);
  const offer = useCreditsOffer(notice.upgrade);
  const detail = withRefillDay(notice.detail, offer?.refill);
  const retry = useRef(onRetry);
  retry.current = onRetry;
  const canRetry = Boolean(onRetry) && !busy;
  useEffect(() => {
    if (!resume || !notice.resetsAt || !canRetry) return undefined;
    let timer;
    const check = () => {
      const left = notice.resetsAt - Date.now();
      if (left <= 0) { setResume(false); retry.current?.(); }
      else timer = setTimeout(check, Math.min(left, 60_000));
    };
    check();
    return () => clearTimeout(timer);
  }, [resume, notice.resetsAt, canRetry]);
  return <section className="quota-card" aria-label={notice.title}>
    <div className="quota-card-heading" role="status"><span className="quota-card-icon"><Icon name="clock" size={20}/></span><strong>{notice.title}</strong></div>
    <p>{resume ? `Auto-continuing · ${detail}` : detail}</p>
    {notice.resetsAt && onRetry && <label className="quota-auto"><input type="checkbox" checked={resume} disabled={!canRetry} onChange={e => setResume(e.target.checked)}/><span>Auto-continue when limits reset</span></label>}
    {resume && <p className="quota-auto-hint">Keep this chat open to continue automatically.</p>}
    <div className="quota-card-actions">
      {onRetry && <button type="button" className="quota-button" disabled={!canRetry} onClick={() => { setResume(false); onRetry(); }}>Try again</button>}
      {/* "Upgrade plan" only when a plan can be bought now; until then the same page shows what is left and when. */}
      {onUsage && notice.upgrade && (offer?.upgrade
        ? <button type="button" className="quota-button quota-button-primary" onClick={onUsage}><Icon name="spark" size={16}/>Upgrade plan</button>
        : <button type="button" className="quota-button quota-button-primary" onClick={onUsage}><Icon name="gauge" size={16}/>Plan and usage</button>)}
      {onUsage && !notice.upgrade && !notice.service && <button type="button" className="quota-button quota-button-primary" onClick={onUsage}><Icon name="clock" size={16}/>Open usage settings</button>}
    </div>
  </section>;
}

export function AssistantMessage({ m, Icon, onAccounts, onUsage, onAnswer, onMemory = null, busy, renderPlan, renderPlanRequest, onRetry, retryWith = null, onBranch = null, onShare, onContinueTeam, projectId, notify, versions = null, who: whoGiven = 'Manager' }) {
  // Parsed once per version of the message (reply-view.mjs): drawing the chat again for a new word of another reply
  // does not read this one again.
  const { direct, label, usage, remembered, quota, body, question, questions, plan, brief, segments, facts, hasFacts } = replyView(m);
  const who = direct ? 'Work directly' : whoGiven;
  // The model and level under the reply (or "Orqestra AI · 2 models") opens who made it, from its real calls.
  const [showRoute, setShowRoute] = useState(false);
  // The same value while the project is the same, so the pictures in the text are not drawn again for nothing.
  const pictures = useMemo(() => (projectId ? { projectId, base: '' } : null), [projectId]);
  return (
    <MarkdownImages.Provider value={pictures}>
    <div className={`message message-manager message-live message-${m.status}`}>
      {m.agent?.name && <div className="message-agent"><Icon name="robot" size={14}/><span>{m.agent.name}</span></div>}
      <div className="message-body md-body">{(/^(Answering in chat:|The previous AI reached)/.test(m.routedReason || '')) && <p className="live-note" role="status">{m.routedReason}</p>}
        {(() => {
          if (!segments.some((s) => s.kind !== 'text')) return <Markdown text={body} streaming={m.status === 'streaming'} />;
          return segments.map((s, i) => (s.kind === 'text' ? <Markdown key={i} text={s.text} streaming={m.status === 'streaming' && i === segments.length - 1} /> : s.kind === 'changes' ? <WorkChanges key={i} changes={s} projectId={projectId} /> : s.kind === 'agent' ? <AgentLine key={i} agent={s} /> : <WorkSteps key={i} steps={s.steps} projectId={projectId} />));
        })()}
      </div>
      {m.status === 'streaming' && <LiveTeam team={liveTeam(m.agents, segments)} />}
      <LiveStatus state={m.status} status={m.status === 'streaming' ? liveStatus(m, (() => { const last = segments.at(-1); return last?.kind === 'steps' ? liveLabel(last.steps.at(-1)) : null; })()) : null} since={m.startedAt} />
      {m.status === 'stopped' && <div className="live-note">Stopped.</div>}
      {quota && <QuotaCard notice={quota} Icon={Icon} onRetry={onRetry} onUsage={onUsage || onAccounts} busy={busy}/>}
      {m.status === 'failed' && !quota && (
        (() => { const f = failureView(m); return (
          <div className={`reply-failure is-${f.kind}`} role="alert">
            <Icon name={f.kind === 'offline' ? 'globe' : 'info'} size={15}/>
            <div className="reply-failure-text">
              <strong>{f.title}</strong>
              <span>{f.text}</span>
              {f.detail && <small>{f.detail}</small>}
            </div>
            <div className="reply-failure-actions">
              {(f.accounts || ['not_installed', 'not_signed_in', 'not_subscription'].includes(m.reason)) && onAccounts && <button type="button" className="button" onClick={onAccounts}>Open AI settings</button>}
              {onRetry && <button type="button" className="button" disabled={busy} onClick={onRetry}>Try again</button>}
            </div>
          </div>); })()
      )}
      {m.status === 'failed' && m.fallback && <div className="message-body team-fallback">{m.fallback}</div>}
      {plan && renderPlan && renderPlan(plan, m)}
      {brief && renderPlanRequest && renderPlanRequest(brief, m)}
      {question && !m.answered && <QuestionCard questions={questions} disabled={busy} onAnswer={(choices) => onAnswer(m.id, answersFor(questions, choices), answeredSummary(questions, choices))}/>}
      {question && m.answered && <div className="question-answered-list">{(m.answered.items || [{ question: question.question, answer: m.answered.kind === 'skip' ? 'Skipped — the Manager decides' : m.answered.label }]).map((item, i) => <div key={i} className="question-answered"><span>{item.question}</span><strong>{item.answer}</strong></div>)}</div>}
      {m.status === 'done' && m.cutOff && <div className="reply-cutoff" role="status"><Icon name="info" size={14}/><span>{CUT_OFF.text}</span>{onRetry && !m.answered && <button type="button" className="button" disabled={busy} onClick={() => onAnswer(m.id, CUT_OFF.ask, { kind: 'continue', label: 'Continue' })}>Continue</button>}</div>}
      {/* What the reply saved to memory. A click opens the memory, where it can be read and removed (as "Memory updated" in ChatGPT). */}
      {remembered.facts.length > 0 && (onMemory
        ? <button type="button" className="memory-saved memory-saved-button" title={`${remembered.facts.join('\n')}\n\nClick to see or remove what is remembered.`} onClick={onMemory}><Icon name="spark" size={13}/> Remembered</button>
        : <div className="memory-saved" title={remembered.facts.join('\n')}><Icon name="spark" size={13}/> Remembered</div>)}
      {direct && m.status === 'done' && onContinueTeam && <button type="button" className="continue-team" onClick={onContinueTeam} title="The team writes the result from the files in the project folder, and every connected AI reviews it until all approve">Continue with the team</button>}
      {m.status !== 'streaming' && <MessageActions text={body} readId={m.id} usage={[who, label, usage].filter(Boolean).join(' · ')} label={facts?.label ? <WhoLabel label={facts.label}/> : (m.providerName || '')} onRetry={quota ? null : onRetry} retryWith={quota ? null : retryWith} onBranch={quota ? null : onBranch} onShare={onShare} versions={versions} Icon={Icon} notify={notify} document={projectId && m.status === 'done' && looksLikeDocument(body) ? { projectId, text: body } : null} details={hasFacts ? { open: showRoute, toggle: () => setShowRoute((v) => !v) } : null} />}
      {showRoute && hasFacts && <ReplyDetails facts={facts} />}
    </div>
    </MarkdownImages.Provider>
  );
}

// A message you sent, as in Claude and Gemini: a long one (pasted logs, a long brief) shows its first lines, faded, with
// Show more under it, so it does not push the conversation off the screen. Whether it is long is measured, not guessed
// from its length, so a short message never gets the button, at any width. Copy and Edit still use the whole text.
export function UserText({ text }) {
  const body = useRef(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || open) return undefined;
    const check = () => setLong(el.scrollHeight > el.clientHeight + 2);
    check();
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(check) : null;
    watch?.observe(el);
    return () => watch?.disconnect();
  }, [text, open]);
  return <>
    <div ref={body} className={`message-body${open ? '' : ' is-clamped'}${long && !open ? ' is-long' : ''}`}>{text}</div>
    {(long || open) && <button type="button" className="message-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? 'Show less' : 'Show more'}</button>}
  </>;
}

// Under a reply, like Claude and ChatGPT: copy the answer, try it again, and who answered with which model.
// A sent message edited in place (chats.mjs: rewritable): its text in a box, with Cancel and Send. Send asks again from
// this message, so the reply after it is replaced; Cancel or Esc leaves the chat as it was. Enter sends as in the
// message box (a new line on a phone), Shift+Enter is a new line.
export function MessageRewrite({ text, onSend, onCancel }) {
  const [value, setValue] = useState(String(text || ''));
  const box = useRef(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [value]);
  const next = value.trim();
  const changed = Boolean(next) && next !== String(text || '').trim();
  const send = () => { if (changed) onSend(next); };
  return <div className="message-rewrite">
    <textarea ref={box} dir="auto" value={value} rows={1} aria-label="Edit your message" onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
        else if (sendsOnEnter(e)) { e.preventDefault(); send(); }
      }} />
    <div className="message-rewrite-actions">
      <button type="button" className="shell-button" onClick={onCancel}>Cancel</button>
      <button type="button" className="shell-button primary" disabled={!changed} onClick={send}>Send</button>
    </div>
  </div>;
}

// "Try again with…" beside Retry, as in Claude: the same question to another AI (live-chat.mjs: retryChoices). That AI
// answers this time only, "Who answers" stays as it was, and the new answer is kept beside the old one (‹ 1/2 ›), so
// the two can be compared. Arrow keys move through the rows; Escape closes the menu and gives focus back to its button.
function RetryWith({ choices, onPick, Icon }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const menu = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    menu.current?.querySelector('button')?.focus();
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('.retry-with-button')?.focus(); } };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('keydown', key); };
  }, [open]);
  const arrows = (e) => {
    const row = nextMenuRow([...(menu.current?.querySelectorAll('button') || [])], document.activeElement, e.key);
    if (row) { e.preventDefault(); row.focus(); }
  };
  return <span className="retry-with" ref={box}>
    <button type="button" className="action-button retry-with-button" title="Try again with another AI" aria-label="Try again with another AI" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="chevron" size={12} style={{ transform: 'rotate(90deg)' }} /></button>
    {open && <div className="picker-menu retry-menu" role="menu" aria-label="Try again with" ref={menu} onKeyDown={arrows}>
      <div className="picker-heading" role="presentation">Try again with</div>
      {choices.map((c) => {
        const logo = vendorOf(c.logoModel, c.logoProvider);
        return <button key={c.key} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(c.target); }}>
          {logo ? <AILogo id={logo} size={16} className="picker-logo" /> : <span className="picker-logo-blank" />}
          <span className="picker-text"><strong>{c.name}</strong></span>
        </button>;
      })}
    </div>}
  </span>;
}

// versions: { at, count, onShow(to), disabled } for a turn that Retry or Edit gave more than one version (chat-versions.mjs).
// The line under a branch's copied conversation (chats.mjs, branchChat): the chat it came from, as ChatGPT shows it, with
// a link back while that chat is still here.
export function BranchNote({ m, onOpen = null }) {
  const name = m.from?.name || 'another chat';
  return <div className="branch-note" role="note">
    <span className="branch-note-text">Branched from {onOpen ? <button type="button" className="branch-note-link" onClick={onOpen}>{name}</button> : <strong>{name}</strong>}</span>
  </div>;
}

export function MessageActions({ text, usage, label, onRetry, retryWith = null, onBranch = null, readId = null, Icon, onEdit, editTitle = 'Edit: put this message back in the box', onShare, document: doc = null, notify, details = null, versions = null }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const done = () => { setCopied(true); setTimeout(() => setCopied(false), 1500); };
    void copyText(stripNotes(text).trim()).then((ok) => { if (ok) done(); });
  };
  return <div className="message-actions">
    {versions && <span className="message-versions" role="group" aria-label={`Version ${versions.at + 1} of ${versions.count}`}>
      <button type="button" className="action-button" title="Previous version" aria-label="Previous version" disabled={versions.disabled || versions.at <= 0} onClick={() => versions.onShow(versions.at - 1)}><Icon name="chevron" size={14} style={{ transform: 'rotate(180deg)' }} /></button>
      <span className="message-versions-count" aria-hidden="true">{versions.at + 1}/{versions.count}</span>
      <button type="button" className="action-button" title="Next version" aria-label="Next version" disabled={versions.disabled || versions.at >= versions.count - 1} onClick={() => versions.onShow(versions.at + 1)}><Icon name="chevron" size={14} /></button>
    </span>}
    {text && <button type="button" className="action-button" title={copied ? 'Copied' : 'Copy'} aria-label={copied ? 'Copied' : 'Copy'} onClick={copy}><Icon name={copied ? 'check' : 'copy'} size={15} /></button>}
    {text && readId && <ReadAloud id={readId} text={text} Icon={Icon} notify={notify}/>}
    {onEdit && <button type="button" className="action-button" title={editTitle} aria-label="Edit" onClick={onEdit}><Icon name="edit" size={15} /></button>}
    {onRetry && <button type="button" className="action-button" title="Retry: ask again for a new answer" aria-label="Retry" onClick={onRetry}><Icon name="retry" size={15} /></button>}
    {onRetry && retryWith?.choices?.length > 1 && <RetryWith choices={retryWith.choices} onPick={retryWith.onPick} Icon={Icon} />}
    {onBranch && <button type="button" className="action-button" title="Branch in new chat: go on from this answer in a new chat, and keep this one as it is" aria-label="Branch in new chat" onClick={onBranch}><Icon name="branch" size={15} /></button>}
    {onShare && <button type="button" className="action-button" title="Share with the team: post this answer in the team chat as a Manager summary" aria-label="Share with team" onClick={onShare}><Icon name="link" size={15} /></button>}
    {doc && <OpenAs source={doc} notify={notify} compact />}
    {label && (details
      ? <button type="button" className="message-who message-who-button" aria-expanded={details.open} title="Who made this reply: models, levels, tokens, cost and time" onClick={details.toggle}>{label}</button>
      : <span className="message-who" title={usage || undefined}>{label}</span>)}
  </div>;
}

// Read aloud, as in ChatGPT: a voice on this computer reads the reply (read-aloud.mjs); a second click stops it.
// Leaving the chat stops it too, so no voice goes on reading a chat that is no longer shown.
function ReadAloud({ id, text, Icon, notify }) {
  const reading = useSyncExternalStore(reader.subscribe, () => reader.current() === id);
  useEffect(() => () => { if (reader.current() === id) reader.stop(); }, [id]);
  if (!reader.supported) return null;
  const toggle = () => {
    if (reading) { reader.stop(); return; }
    void reader.read(id, text).then((result) => {
      if (result === 'nothing') notify?.('This reply is only code, math or pictures, so there is nothing to read aloud.');
      else if (result === 'no-voice') notify?.("Read aloud needs a voice on this computer. Add one in your system's speech settings.");
    });
  };
  return <button type="button" className="action-button" title={reading ? 'Stop reading' : 'Read aloud'} aria-label={reading ? 'Stop reading' : 'Read aloud'} onClick={toggle}><Icon name={reading ? 'stop' : 'speaker'} size={15} /></button>;
}

// What the chat shows after the questions were answered (kept on the message as `answered`).
function answeredSummary(questions, choices) {
  const answer = (c) => (c.kind === 'skip' ? 'Skipped — the Manager decides' : c.label);
  return { kind: choices.every((c) => c.kind === 'skip') ? 'skip' : 'answers', label: answer(choices[0]), items: questions.map((q, i) => ({ question: q.question, answer: answer(choices[i]) })) };
}

// Questions from the Manager, one at a time like Lovable: a click on an option answers it and shows the
// next question; the last answer sends them all as one message. "Write your own" takes free text, and
// "Let the Manager decide" leaves that choice to the Manager. Back goes to the previous question.
export function QuestionCard({ questions, onAnswer, disabled }) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState(() => questions.map(() => null));
  const [own, setOwn] = useState('');
  const q = questions[step];
  const total = questions.length;
  const answer = (choice) => {
    if (disabled) return;
    const next = answers.map((a, i) => (i === step ? choice : a));
    setAnswers(next);
    setOwn('');
    if (step + 1 < total) setStep(step + 1);
    else onAnswer(next);
  };
  const back = () => { if (step > 0) { setStep(step - 1); const prev = answers[step - 1]; setOwn(prev?.kind === 'own' ? prev.text : ''); } };
  const picked = answers[step];
  return (
    <div className="question-card question-steps" role="group" aria-label={q.question}>
      {total > 1 && <div className="question-progress">
        <span>Question {step + 1} of {total}</span>
        <span className="question-dots" aria-hidden="true">{questions.map((_, i) => <i key={i} className={i < step ? 'is-done' : i === step ? 'is-current' : ''} />)}</span>
      </div>}
      <div className="question-title" key={`t${step}`}>{q.question}</div>
      <div className="question-options question-step" key={`o${step}`}>
        {q.options.map((o, i) => (
          <button type="button" key={i} disabled={disabled} className={`question-option ${picked?.kind === 'option' && picked.index === i ? 'is-selected' : ''} ${i === q.recommended ? 'is-pick' : ''}`} onClick={() => answer({ kind: 'option', index: i, label: o.label })}>
            <span className="question-text">
              <strong>{o.label}{i === q.recommended && <em className="question-pick">Manager's pick</em>}</strong>
              {o.description && <small>{o.description}</small>}
            </span>
            <span className="question-go" aria-hidden="true">→</span>
          </button>
        ))}
        <form className="question-option question-own" onSubmit={(e) => { e.preventDefault(); if (own.trim()) answer({ kind: 'own', text: own, label: own.trim() }); }}>
          <input className="question-own-input" type="text" maxLength={2000} placeholder="Write your own…" aria-label="Write your own answer" value={own} onChange={(e) => setOwn(e.target.value)} disabled={disabled}/>
          <button type="submit" className="shell-button primary" disabled={disabled || !own.trim()}>{step + 1 < total ? 'Next' : 'Send'}</button>
        </form>
      </div>
      <div className="question-actions">
        {step > 0 && <button type="button" className="shell-button question-back" disabled={disabled} onClick={back}>Back</button>}
        <button type="button" className="shell-button" disabled={disabled} onClick={() => answer({ kind: 'skip', label: 'Skipped' })}>{total > 1 ? 'Let the Manager decide' : 'Skip'}</button>
      </div>
    </div>
  );
}

// A reply waits for the person: a web search would send words from the message outside this computer. Discreet,
// above the composer like the access card; the reply continues by itself after the answer (App.jsx answerWebSearch).
export function WebSearchCard({ ask, onAnswer }) {
  if (!ask) return null;
  return (
    <section className="chat-access-request web-search-request" role="group" aria-label="Allow web search">
      <strong>Search the web?</strong>
      <p>{ask.reason}</p>
      {ask.sends.length > 0 && <p className="web-search-sends">Sent to {ask.to}:{ask.sends.map((q, i) => <q key={i}>{q}</q>)}</p>}
      <div className="chat-access-actions">
        <button type="button" className="button" onClick={() => onAnswer('deny')} title="Answer without searching. Nothing is sent.">Deny</button>
        <button type="button" className="button" onClick={() => onAnswer('standing')} title="Always allow web search in this project, also for the agents of its team runs. You can turn it off in Settings → Permissions.">Always allow</button>
        <button type="button" className="button primary-button" onClick={() => onAnswer('once')} title="Allow web search for this message only.">Allow</button>
      </div>
    </section>
  );
}
