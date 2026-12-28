// Which app the window belongs to (main/flavor.ts): "dev" is Orqestra Dev, the app used with one's own AI
// subscriptions; "commercial" is Orqestra, the customer app. A browser preview (no app info) counts as Dev.

import { resetText } from './backup-ui.mjs';
import { whyNoAnswer } from './live-chat.mjs';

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

// Why no AI can answer yet, and what to offer: the card in an empty chat, and `note` for when a message or an answer
// cannot be sent. Orqestra Dev says what holds the person's own AIs back (devNotReady; note null: each place keeps its
// own words). The customer app has Orqestra AI from the start, so it says why that is not ready (its aiState from
// main/orqestra-ai) or, when it is ready, that the AI chosen under the message box is not available. action: 'accounts'
// opens the accounts page (at the AI named by `focus`, if any), 'retry' checks the AIs again, null offers no button.
export function notReady(statuses, customer, chosen = null) {
  if (!customer) return devNotReady(statuses, chosen);
  const ai = (Array.isArray(statuses) ? statuses : []).find((s) => s?.provider === ORQESTRA_AI);
  const page = accountsPageName(true);
  if (ai?.subscription) {
    return { title: 'The AI you chose is not available', text: 'Choose another one below the message box, or Auto to let Orqestra pick.', button: null, action: null, note: 'The AI you chose is not available. Choose another one below the message box.' };
  }
  if (ai?.aiState === 'unreachable') {
    return { title: 'Orqestra AI could not be reached', text: 'Check your internet connection, then try again.', button: 'Try again', action: 'retry', note: 'Orqestra AI could not be reached. Check your connection and try again.' };
  }
  if (ai?.aiState === 'signed_out') {
    return { title: 'Sign in to use Orqestra AI', text: 'Orqestra AI comes with your Orqestra account.', button: `Open ${page}`, action: 'accounts', note: 'Sign in to Orqestra to use Orqestra AI.' };
  }
  return { title: 'Orqestra AI is not on yet', text: `Until it is, you can add your own API key (Anthropic, OpenAI, Google and more) under ${page}.`, button: 'Add an API key', action: 'accounts', note: `Orqestra AI is not on yet. Until it is, you can add your own API key under ${page}.` };
}

// The account each of the person's own AI tools signs in with.
const ACCOUNT = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Google', copilot: 'GitHub', kimi: 'Kimi' };

// Orqestra Dev's card, for the same reasons as the message that says why nothing can be sent (live-chat.mjs). It used
// to ask everyone to connect an AI, also someone whose Claude Code was installed but signed out, whose AI had only
// reached its usage limit, or whose API keys were switched off.
function devNotReady(statuses, chosen) {
  const { reason, tool, others } = whyNoAnswer(statuses, chosen);
  const name = tool?.name || 'Your AI';
  if (reason === 'usedUp') {
    return { title: `${name} has reached its usage limit`, text: [resetText(tool.exhausted?.reset), others ? 'Choose another AI below the message box.' : 'You can connect another AI in the meantime.'].filter(Boolean).join(' '),
      button: others ? null : 'Connect another AI', action: others ? null : 'accounts', note: null };
  }
  if (reason === 'signIn') {
    const account = ACCOUNT[tool.provider] || name;
    return { title: `Sign in to ${name}`, text: tool.signedIn ? `${name} is signed in with an API key, which Orqestra does not use. Sign in with your ${account} account instead.` : `${name} is installed on this computer. Sign in once with your ${account} account and it is ready.`,
      button: 'Sign in', action: 'accounts', focus: tool.provider, note: null };
  }
  if (reason === 'keysOff') return { title: 'Your API keys are off', text: 'Turn on Allow metered API usage in AI accounts to use them. The AI company bills each request.', button: 'Open AI accounts', action: 'accounts', note: null };
  if (reason === 'chosen') return { title: 'The AI you chose is not available', text: 'Choose another one below the message box.', button: null, action: null, note: null };
  return { title: 'Connect an AI to start', text: 'Orqestra works with the AI you already pay for: Claude, ChatGPT (Codex), Gemini, Copilot or Kimi. Sign in once and it is ready.', button: 'Connect an AI', action: 'accounts', note: null };
}

// While the app is still reading which AIs are ready (the first check after it starts).
export const AI_STARTING = 'Orqestra AI is still starting. Try again in a moment.';

// What the customer app says where no AI can work yet (the usage card and popup, Settings → AI, the agent form, the
// button below the message box); null in Orqestra Dev, which asks for one of the person's own AI tools. There is no
// subscription to connect there: only Orqestra AI, not ready yet, or not reported at all in the first moment after
// the app starts. button: the page that shows why and lets the person add an API key of their own.
export function noAIYet(statuses, customer) {
  if (!customer) return null;
  return { text: isCustomerApp(statuses) ? connectFirst(true) : AI_STARTING, button: accountsPageName(true) };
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
