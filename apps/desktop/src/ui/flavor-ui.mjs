// Which app the window belongs to (main/flavor.ts): "dev" is Orqestra Dev, the app used with one's own AI
// subscriptions; "commercial" is Orqestra, the customer app. A browser preview (no app info) counts as Dev.

export function flavorOf(appInfo) {
  const commercial = appInfo?.flavor === 'commercial';
  return { id: commercial ? 'commercial' : 'dev', commercial, dev: !commercial, name: commercial ? 'Orqestra' : 'Orqestra Dev' };
}

// The customer app, from the AI list alone, for parts of the window that get the list but not the app's info: Orqestra
// AI exists only in the customer app (main.ts creates it for the commercial flavor), ready or not.
export const ORQESTRA_AI = 'conn_orqestraai';
export function isCustomerApp(statuses) {
  return (Array.isArray(statuses) ? statuses : []).some((s) => s?.provider === ORQESTRA_AI);
}

// The page with the plan, credits and own API keys is "Plan and usage" in the customer app; in Orqestra Dev it is about
// the person's own AI accounts.
export function accountsPageName(customer) {
  return customer ? 'Plan and usage' : 'AI accounts';
}

// What to do when no AI can work yet. Orqestra Dev uses the person's own AI tools; the customer app has Orqestra AI.
export function connectFirst(customer) {
  return customer ? 'Orqestra AI is not ready yet. Check it under Plan and usage.' : 'Connect Claude Code, Codex, Gemini, Copilot or Kimi first, in AI accounts.';
}

// The note under an agent's AI in its form: how the work is paid for, in each app's words. In the customer app Orqestra
// AI is paid from the person's credits, never through a subscription of their own.
export function agentBillingNote({ real = false, isAuto = false, billing = null, customer = false } = {}) {
  if (!real) return customer ? 'Without an AI this agent cannot work yet. Choose Auto or an Orqestra AI model for it.' : 'Without a tool this agent cannot work yet. Connect Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts to choose one.';
  if (isAuto) return customer ? 'Orqestra picks the model for each task. The work is paid from your Orqestra credits.' : 'Runs on your own subscriptions through the official tools. Nothing is billed per use.';
  if (billing === 'api') return `Runs on an API key: the provider bills each use separately, outside your ${customer ? 'Orqestra credits' : 'subscriptions'}. Orqestra still checks its work and you review it before anything is written.`;
  if (billing === 'local') return 'Runs on your own model. Orqestra checks its work and you review it before anything is written.';
  return customer ? 'Runs on Orqestra AI, paid from your Orqestra credits.' : 'Runs on your own subscription through the official tool. Nothing is billed per use.';
}
