import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { quotaNotice } from './live-chat.mjs';
import { creditsLine } from './ai-settings.mjs';
import { ORQESTRA_AI, accountsPageName, agentBillingNote, connectFirst, isCustomerApp } from './flavor-ui.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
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

  it('shows Upgrade plan as the card\u2019s main button, with buttons that never wrap', () => {
    const chat = read('LiveChat.jsx');
    expect(chat).toContain('{onUsage && notice.upgrade && <button type="button" className="quota-button quota-button-primary" onClick={onUsage}><Icon name="spark" size={16}/>Upgrade plan</button>}');
    expect(chat).toContain('{onUsage && !notice.upgrade && !notice.service &&');
    expect(read('livechat.css')).toMatch(/\.quota-button\{[^}]*white-space:nowrap\}/);
  });
});

describe('credits in Usage left', () => {
  const answer = (balance) => ({ state: 'ready', billing: { plan: 'free', planMicros: 1_000_000, balanceMicros: balance, spentMicros: 1_000_000 - balance, budgetMicros: null, periodStart: '2026-12-01', paymentsMode: 'test', models: [] }, models: [] });

  it('says what is left of the plan, read from Orqestra, and never guesses', () => {
    expect(creditsLine(null)).toEqual({ unknown: 'Checking your credits…' });
    expect(creditsLine({ state: 'unreachable' }).unknown).toBeTruthy();
    expect(creditsLine(answer(640_000))).toEqual({ plan: 'Free', left: 64, text: '$0.64 of $1.00 left this period', usedUp: false });
    expect(creditsLine(answer(0))).toMatchObject({ left: 0, usedUp: true });
  });

  it('replaces Orqestra AI\u2019s "Not reported yet" with the credits, and names the page as the customer app does', () => {
    const activity = read('Activity.jsx');
    expect(activity).toContain('{row.provider === ORQESTRA_AI ? <CreditsLine credits={credits} onPlans={onAccounts}/>');
    expect(activity).toContain("{customer ? 'Plan and usage' : 'Manage accounts'}");
    expect(activity).toContain("{customer ? 'Plan and usage' : 'Manage AI accounts'}");
    expect(activity).toContain("api.billing(false).then((a) => { if (live) setAnswer(a); })");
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

  it('calls the plan page Plan and usage, with own API keys and their metered switch under Advanced', () => {
    const page = read('AddAI.jsx');
    expect(page).toContain('const pageName = accountsPageName(commercial);');
    expect(page).toContain('<div><h1>{pageName}</h1></div>');
    expect(page).toContain('{!commercial && meteredCard}');
    expect(page).toContain('<summary>Advanced · Bring your own API keys</summary>{meteredCard}');
    expect(page).toContain('not from your Orqestra credits.');
  });
});
