import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { quotaNotice } from './live-chat.mjs';
import { creditsLine } from './ai-settings.mjs';
import { AI_STARTING, ORQESTRA_AI, accountsPageName, agentBillingNote, connectFirst, isCustomerApp, noAIYet, notReady } from './flavor-ui.mjs';

// Windows checks the files out with CRLF line endings; the checks below are written with LF.
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// The gateway's refusals in the person's words (main/orqestra-ai/orqestra-ai.ts), read from the source so the card's
// rules cannot drift from them.
const gateway = read('../main/orqestra-ai/orqestra-ai.ts');
const refusal = (code) => new RegExp(`\\b${code}: \\{ reason: "usage_limit", message: "([^"]+)" \\}`).exec(gateway)?.[1];
const refused = (code) => ({ status: 'failed', reason: 'usage_limit', error: refusal(code), provider: ORQESTRA_AI, providerName: 'Orqestra AI' });

describe('running out of Orqestra AI credits', () => {
  it('offers a bigger plan when the person\u2019s own credits are used up', () => {
    expect(refusal('no_credits')).toBeTruthy();
    expect(quotaNotice(refused('no_credits'))).toMatchObject({ title: 'Monthly credits used up', upgrade: true, service: false });
    expect(quotaNotice(refused('free_cap'))).toMatchObject({ title: 'Free use used up', upgrade: true });
  });

  it('does not offer a plan for a budget, a busy minute or Orqestra\u2019s own safeguard', () => {
    for (const code of ['budget', 'project_budget', 'rate_limited', 'too_many_open']) expect(quotaNotice(refused(code)).upgrade).toBe(false);
    expect(quotaNotice(refused('service_cap'))).toMatchObject({ upgrade: false, service: true });
    expect(quotaNotice({ status: 'failed', reason: 'usage_limit', error: 'Your limit is used up.', providerName: 'Claude Code' }).upgrade).toBe(false);
  });

  it('shows Upgrade plan as the card\u2019s main button only when a plan can be bought, with buttons that never wrap', () => {
    const chat = read('LiveChat.jsx');
    expect(chat).toContain('{onUsage && notice.upgrade && (offer?.upgrade');
    expect(chat).toContain('? <button type="button" className="quota-button quota-button-primary" onClick={onUsage}><Icon name="spark" size={16}/>Upgrade plan</button>');
    expect(chat).toContain(': <button type="button" className="quota-button quota-button-primary" onClick={onUsage}><Icon name="gauge" size={16}/>Plan and usage</button>)}');
    // The day the free credits fill up again, read from the same answer as Plan and usage.
    expect(chat).toContain('const detail = withRefillDay(notice.detail, offer?.refill);');
    expect(chat).toContain("api.billing(false).then((a) => { if (live && a?.billing) setOffer(creditsOffer(a.billing)); })");
    expect(chat).toContain('{onUsage && !notice.upgrade && !notice.service &&');
    expect(read('livechat.css')).toMatch(/\.quota-button\{[^}]*white-space:nowrap\}/);
  });
});

describe('credits in Usage left', () => {
  const answer = (balance) => ({ state: 'ready', billing: { plan: 'free', planMicros: 1_000_000, balanceMicros: balance, spentMicros: 1_000_000 - balance, budgetMicros: null, periodStart: '2026-12-01', paymentsMode: 'test', models: [] }, models: [] });

  it('says what is left of the plan, read from Orqestra, and never guesses', () => {
    expect(creditsLine(null)).toEqual({ unknown: 'Checking your credits…' });
    expect(creditsLine({ state: 'unreachable' }).unknown).toBeTruthy();
    expect(creditsLine(answer(640_000))).toEqual({ plan: 'Free', left: 64, text: '$0.64 of $1.00 left this period', usedUp: false, upgrade: false });
    expect(creditsLine(answer(0))).toMatchObject({ left: 0, usedUp: true, upgrade: false });
    // Upgrade plan in Usage left only when a plan can be bought now.
    const pro = { id: 'pro', name: 'Pro', monthlyMicros: 20_000_000, priceMonthCents: 2000, priceYearCents: 20000, currency: 'usd', checkout: true };
    expect(creditsLine({ ...answer(0), billing: { ...answer(0).billing, plans: [pro] } }).upgrade).toBe(true);
    expect(read('Activity.jsx')).toContain('{(credits.usedUp || level) && credits.upgrade && onPlans && <button type="button" className="usage-check" onClick={onPlans}>Upgrade plan</button>}');
  });

  it('replaces Orqestra AI\u2019s "Not reported yet" with the credits, and names the page as the customer app does', () => {
    const activity = read('Activity.jsx');
    expect(activity).toContain('{row.provider === ORQESTRA_AI ? <CreditsLine credits={credits} onPlans={onAccounts}/>');
    expect(activity).toContain("{customer ? 'Plan and usage' : 'Manage accounts'}");
    expect(activity).toContain("{customer ? 'Plan and usage' : 'Manage AI accounts'}");
    expect(activity).toContain("api.billing(false).then((a) => { if (live) setAnswer(a); })");
  });

  it('never tells a customer to connect an AI of their own where no AI can work yet, also before Orqestra AI has answered', () => {
    const notOn = { provider: ORQESTRA_AI, installed: true, signedIn: false, subscription: false, aiState: 'not_enabled' };
    expect(noAIYet([notOn], true)).toEqual({ text: 'Orqestra AI is not ready yet. Check it under Plan and usage.', button: 'Plan and usage' });
    expect(noAIYet([], true)).toEqual({ text: AI_STARTING, button: 'Plan and usage' });
    expect(noAIYet([], false)).toBeNull();
    const activity = read('Activity.jsx');
    expect(activity.match(/const customer = commercial \|\| isCustomerApp\(statuses\);/g)).toHaveLength(2);
    expect(activity).toContain("{rows.length === 0 && <p>{noAIYet(statuses, customer)?.text ?? 'Connect Claude Code,");
    expect(activity).toContain("<p>{empty?.text ?? 'No AI is connected yet.'}</p>");
    expect(activity).toContain("{empty?.button ?? 'Connect an AI'}</button>");
    const app = read('App.jsx');
    expect(app).toContain('<UsagePanel statuses={chatProviders} commercial={Boolean(flavor.commercial)}');
    expect(app).toContain('<UsageButton statuses={chatProviders} commercial={Boolean(flavor.commercial)}');
    // Settings → Usage names the page as each app does.
    const shell = read('Shell.jsx');
    expect(shell).toContain('const customer = flavorOf(appInfo).commercial || isCustomerApp(statuses);');
    expect(shell).toContain('are on the ${accountsPageName(customer)} page.');
    expect(shell).not.toContain('are on the AI accounts page');
    // Settings → AI with no models yet, the button below the message box, the picker's last row and the agent form.
    expect(shell).toContain("<p>{noAIYet(statuses, customer)?.text ?? 'No AI is connected yet. Connect one, and its models appear here.'}</p>");
    expect(shell).toContain('onClick={onAccounts}>Open {accountsPageName(customer)}</button>');
    expect(shell).toContain('<AIModelSettings commercial={customer}');
    const chat = read('LiveChat.jsx');
    expect(chat).toContain('const customer = commercial || isCustomerApp(statuses);');
    expect(chat).toContain("{customer ? 'Plan and usage' : signIn ? `Sign in to ${signIn.name || 'your AI'}` : 'Connect an AI'}</button>");
    // The customer app never names a tool of its own to sign in to there.
    expect(chat).toContain('const why = customer ? null : whyNoAnswer(statuses);');
    expect(app).toContain('<ChatTargetPicker target={target} statuses={chatProviders} commercial={Boolean(flavor.commercial)}');
    const runtime = read('AgentRuntime.jsx');
    expect(runtime).toContain("{customer ? 'No AI yet (cannot work)' : 'No tool yet (cannot work)'}");
    expect(runtime).toContain("{tools.length === 0 && <small>{customer ? connectFirst(true) : 'Connect an AI first.'}</small>}");
    expect(app).toContain('<AgentRunsOn run={run} onChange={setRun} tools={tools} customer={isCustomerApp(statuses)}');
    expect(read('AgentsPage.jsx')).toContain('<AgentRunsOn run={run} onChange={setRun} tools={tools} customer={isCustomerApp(statuses)}');
    expect(read('ProjectTree.jsx')).toContain("tree.customer ? 'Add your own API key under Plan and usage, and Orqestra can give it work.'");
  });
});

describe('the customer app\u2019s words', () => {
  it('knows the customer app from Orqestra AI in the AI list', () => {
    expect(isCustomerApp([{ provider: 'claude' }, { provider: ORQESTRA_AI }])).toBe(true);
    expect(isCustomerApp([{ provider: 'claude' }, { provider: 'codex' }])).toBe(false);
    expect(isCustomerApp(null)).toBe(false);
    expect(accountsPageName(true)).toBe('Plan and usage');
    expect(accountsPageName(false)).toBe('AI accounts');
  });

  it('never tells a customer to connect Claude Code or Codex', () => {
    expect(connectFirst(true)).toBe('Orqestra AI is not ready yet. Check it under Plan and usage.');
    expect(connectFirst(false)).toBe('Connect Claude Code, Codex, Gemini, Copilot or Kimi first, in AI accounts.');
    for (const args of [{}, { real: true, isAuto: true }, { real: true, billing: 'orqestra' }, { real: true, billing: 'api' }]) {
      expect(agentBillingNote({ ...args, customer: true })).not.toMatch(/Claude Code|Codex|subscription/);
    }
    expect(agentBillingNote({ real: true, billing: 'orqestra', customer: true })).toBe('Runs on Orqestra AI, paid from your Orqestra credits.');
  });

  it('keeps Orqestra Dev\u2019s notes word for word', () => {
    expect(agentBillingNote({ real: true, isAuto: true })).toBe('Runs on your own subscriptions through the official tools. Nothing is billed per use.');
    expect(agentBillingNote({ real: true, billing: 'api' })).toBe('Runs on an API key: the provider bills each use separately, outside your subscriptions. Orqestra still checks its work and you review it before anything is written.');
    expect(agentBillingNote({ real: true, billing: 'local' })).toBe('Runs on your own model. Orqestra checks its work and you review it before anything is written.');
    expect(agentBillingNote({ real: true })).toBe('Runs on your own subscription through the official tool. Nothing is billed per use.');
    expect(agentBillingNote({})).toBe('Without a tool this agent cannot work yet. Connect Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts to choose one.');
  });

  it('uses those words in the window', () => {
    const app = read('App.jsx');
    expect(app).toContain('agentBillingNote({real,isAuto,billing:toolStatus?.billing,customer:isCustomerApp(statuses)})');
    expect(app).toContain('if(!changed.length){setToast(connectFirst(flavor.commercial));return;}');
    expect(app).toContain('<NewProjectWizard Icon={Icon} web={Boolean(appInfo?.web)} commercial={flavor.commercial}');
    expect(read('NewProject.jsx')).toContain("{teamReady ? `A Planner, two Builders and a Reviewer on ${commercial ? 'Orqestra AI' : 'your connected AIs'}.` : connectFirst(commercial)}");
    expect(read('LiveChat.jsx')).toContain('<strong>Use your own API key</strong><small>Opens Plan and usage</small>');
    expect(read('Shell.jsx')).toContain('These are the models Orqestra AI offers you. To add your own API keys, open');
  });

  describe('when no AI can answer yet', () => {
    const ai = (fields) => [{ provider: ORQESTRA_AI, name: 'Orqestra AI', installed: true, ...fields }, { provider: 'conn_myopenai', subscription: true }];

    it('says why Orqestra AI is not ready, with the step that helps', () => {
      expect(notReady(ai({ subscription: false, aiState: 'unreachable' }), true)).toMatchObject({ title: 'Orqestra AI could not be reached', button: 'Try again', action: 'retry' });
      expect(notReady(ai({ subscription: false, aiState: 'not_enabled' }), true)).toMatchObject({ title: 'Orqestra AI is not on yet', button: 'Add an API key', action: 'accounts' });
      expect(notReady(ai({ subscription: false, aiState: 'signed_out' }), true)).toMatchObject({ button: 'Open Plan and usage', action: 'accounts' });
      // Ready, but the AI chosen under the message box (an API key that was removed, say) is not: no button, the menu is there.
      expect(notReady(ai({ subscription: true, aiState: 'ready' }), true)).toMatchObject({ title: 'The AI you chose is not available', button: null, action: null });
      // Without a state (an older main process) it falls back to "not on yet".
      expect(notReady(ai({ subscription: false }), true).title).toBe('Orqestra AI is not on yet');
      expect(notReady(null, true).title).toBe('Orqestra AI is not on yet');
    });

    it('never names Claude Code, Codex or AI accounts to a customer, and keeps Orqestra Dev\u2019s card', () => {
      for (const aiState of ['unreachable', 'not_enabled', 'signed_out', 'no_backend', 'checking', 'ready']) {
        const card = notReady(ai({ subscription: aiState === 'ready', aiState }), true);
        for (const text of [card.title, card.text, card.note, card.button]) expect(text ?? '').not.toMatch(/Claude Code|Codex|Gemini|Copilot|Kimi|AI accounts/);
        expect(card.note).toBeTruthy();
      }
      expect(AI_STARTING).not.toMatch(/Claude Code|Codex/);
      expect(notReady([], false)).toEqual({ title: 'Connect an AI to start', text: 'Orqestra works with the AI you already pay for: Claude, ChatGPT (Codex), Gemini, Copilot or Kimi. Sign in once and it is ready.', button: 'Connect an AI', action: 'accounts', note: null });
    });

    it('gets Orqestra AI\u2019s state from the main process', () => {
      expect(gateway).toContain('      aiState: this.state,\n');
      expect(read('../main/providers/types.ts')).toContain('aiState?: "ready" | "no_backend" | "signed_out" | "not_enabled" | "unreachable" | "checking";');
    });

    it('shows the card only once the app knows which it is and has checked the AIs, and uses the note in every toast', () => {
      const app = read('App.jsx');
      expect(app).toContain('const aiWaiting=!toolReady&&providersLoaded&&appInfo?notReady(chatProviders,flavor.commercial,chosenTarget?.provider):null;');
      expect(app).toContain('finally{setProvidersLoading(false);setProvidersLoaded(true);}');
      expect(app).toContain('{aiWaiting&&window.orqestra?.chat&&<div className="connect-card"><div><strong>{aiWaiting.title}</strong><span>{aiWaiting.text}</span></div>{aiWaiting.button&&');
      expect(app).toContain("if(aiWaiting.action==='retry')void refreshProviders(true);else{if(aiWaiting.focus)setAccountsFocus({provider:aiWaiting.focus,back:'Back to the chat'});setPage('accounts');}");
      expect(app).toContain('const aiNote=flavor.commercial?(providersLoaded?notReady(chatProviders,true).note:AI_STARTING):null;');
      // Orqestra Dev says why (live-chat.mjs cannotSendText): the customer app keeps its own words first.
      expect(app).toContain("setToast(aiNote?`${aiNote} Nothing was sent.`:`${cannotSend} Nothing was sent.`)");
      // Every toast that names the Dev tools has the customer's words first.
      // (Not the note after the old demo mode was cleaned up: only Orqestra Dev ever had demo mode.)
      const toasts = (app.match(/setToast\([^;]*?(Claude Code, Codex, Gemini, Copilot or Kimi)[^;]*?\)/g) ?? []).filter((t) => !t.startsWith("setToast('Demo mode was removed."));
      expect(toasts.length).toBeGreaterThanOrEqual(8);
      for (const toast of toasts) expect(toast).toMatch(/^setToast\((aiNote|flavor\.commercial|connectFirst)/);
      // And the send button's tooltip.
      expect(app).toContain("title={toolReady?'Send message':(aiNote||cannotSend)}");
      expect(app).toContain('const cannotSend=toolReady?null:cannotSendText(chatProviders,chosenTarget?.provider);');
      // And the Planner's failure when its AI is gone.
      expect(app).toContain("error:flavor.commercial?'No Planner has an AI that works right now. Choose Auto or an Orqestra AI model for it in the tree, or ask the Manager to plan.':'No Planner runs on Claude Code,");
    });
  });

  it('calls the plan page Plan and usage, with own API keys and their metered switch under Advanced', () => {
    const page = read('AddAI.jsx');
    expect(page).toContain('const pageName = accountsPageName(commercial);');
    expect(page).toContain('<div><h1>{pageName}</h1></div>');
    expect(page).toContain('{!commercial && meteredCard}');
    expect(page).toContain('<summary>Advanced<small>Spending limit and your own API keys</small></summary>');
    expect(page).toContain('<section className="plan-keys" aria-label="Your own API keys">{meteredCard}');
    expect(page).toContain('Your Orqestra credits are not used.');
  });

  it('keeps the plan page short: the plans behind one button, where the credits went behind Details, the limit under Advanced', () => {
    const page = read('AddAI.jsx');
    expect(page).toContain('aria-expanded={plansOpen} onClick={() => setPlansOpen((o) => !o)}');
    expect(page).toContain('{plansOpen && <PlanChooser ');
    expect(page).toContain("{details ? 'Hide details' : 'Details'}");
    expect(page).toContain('{details && usage?.rows.length > 0 && <ul className="plan-usage-list"');
    expect(page).toContain('<BudgetForm label="Monthly spending limit"');
    // Check again only where something could not be read; the customer app's heading has Back alone.
    expect(page).toContain("{!commercial && accountsApi && <button className=\"button\" disabled={loading} onClick={check}>");
    expect(page).not.toContain('Where your credits went</h2>');
  });

  it('heads a chat with its own name, not with "Chats", the name of the list it is in', () => {
    expect(read('App.jsx')).toContain("<h1>{general?(generalChats.find(c=>c.current)?.title||'New chat'):project.name}</h1>");
  });
});

describe('New project: the row of steps', () => {
  it('names each step briefly, so the five fit on one line, and keeps the full title as the heading', async () => {
    const { STEPS } = await import('./new-project.mjs');
    expect(STEPS.map((x) => x.short || x.title)).toEqual(['Name', 'Storage', 'GitHub', 'Team', 'Create']);
    expect(STEPS.map((x) => x.title)).toEqual(['Name', 'Where your work is saved', 'GitHub (optional)', 'Teammates and AI team', 'Create']);
    const wizard = read('./NewProject.jsx');
    expect(wizard).toContain("title={x.short ? x.title : undefined}><span>{i < index ? '✓' : i + 1}</span>{x.short || x.title}</li>");
    expect(wizard).toContain(": step.title}</h2>");
  });
});
