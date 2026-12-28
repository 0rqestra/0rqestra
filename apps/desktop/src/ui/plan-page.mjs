// Plan and usage in the customer app: the line under the plan's name, its state, where this period's credits went and
// what a yearly plan saves. Only what Orqestra's server reported (my_ai_billing); nothing is estimated here.
import { creditsOffer, dollars, freeHoldNote, planOffers } from './ai-settings.mjs';
import { modelLabel } from './reply-facts.mjs';

const PLAN_NAMES = { free: 'Free', pro: 'Pro', max: 'Max', business: 'Business', team: 'Team' };

// A day as "December 18" (with the year: "January 18, 2027"). A date without a time ("2026-12-01") is that day
// everywhere; a moment is the person's own day.
export function dayText(iso, { year = false, locale = 'en' } = {}) {
  const at = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return null;
  const utc = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? { timeZone: 'UTC' } : {};
  return new Date(at).toLocaleDateString(locale, { month: 'long', day: 'numeric', ...(year ? { year: 'numeric' } : {}), ...utc });
}

// The plan's state beside its name, in one or two words, only when it is something to notice: a trial, a plan that is
// ending, or a payment that did not go through. A plan that simply runs, and Free, have none.
export function planState(billing) {
  const s = billing?.subscription;
  if (!s) return null;
  if (s.status === 'past_due') return { text: 'Payment due', tone: 'is-warn' };
  if (s.status !== 'active' && s.status !== 'trialing') return null;
  if (s.cancelAtPeriodEnd) return { text: 'Ending', tone: 'is-off' };
  return s.status === 'trialing' ? { text: 'Trial', tone: 'is-ready' } : null;
}

// The button under the plan's name that shows the plans. Upgrade is the main button while a bigger plan can be bought
// and the person has no subscription, or has used up the credits. With a subscription it is Change plan; while nothing
// can be bought it only shows the plans. Null without an answer from Orqestra's server.
export function planButton(billing, { canPay = true } = {}) {
  if (!billing) return null;
  const up = canPay && planOffers(billing).some((o) => o.primary);
  const sub = ['active', 'trialing', 'past_due'].includes(billing.subscription?.status);
  if (sub) return { label: 'Change plan', primary: up && !(Number(billing.balanceMicros) > 0) };
  return up ? { label: 'Upgrade', primary: true } : { label: 'See plans', primary: false };
}

// The line under the plan's name: how it is paid and when it renews or ends, why Free credits are held back, or when
// they fill up again. The plan's name is already above it, so it is not repeated.
export function planLine(billing, locale = 'en') {
  const s = billing?.subscription;
  const end = dayText(s?.periodEnd, { year: true, locale });
  if (s?.status === 'past_due') return { tone: 'is-warning', text: 'Your last payment did not go through. Your plan stays while Stripe tries again; update your card under Manage subscription.' };
  if (s && (s.status === 'active' || s.status === 'trialing')) {
    if (s.cancelAtPeriodEnd) return { tone: '', text: `Ends${end ? ` on ${end}` : ' at the end of the period'}. After that you are on Free.` };
    return { tone: '', text: `Paid ${s.interval === 'year' ? 'yearly' : 'monthly'}${end ? ` · Renews on ${end}` : ''}` };
  }
  if (s && (s.status === 'unpaid' || s.status === 'canceled')) return { tone: '', text: `Your ${PLAN_NAMES[s.plan] || s.plan} subscription has ended. You are on Free.` };
  const hold = freeHoldNote(billing);
  if (hold) return hold;
  const { refill } = creditsOffer(billing);
  return refill ? { tone: '', text: `Free credits fill up again on ${new Date(refill).toLocaleDateString(locale, { month: 'long', day: 'numeric' })}` } : null;
}

// Where this period's credits went: the server's list per model, the costliest first (the most used when nothing cost
// anything), with the rest summed up in one row. `share` sizes each row's bar against the largest.
export function usageRows(models, shown = 5) {
  const list = (Array.isArray(models) ? models : []).map((m) => ({
    key: `${m.provider || ''}:${m.model}`, name: modelLabel(m.model) || m.model, requests: Number(m.requests) || 0,
    tokens: (Number(m.inputTokens) || 0) + (Number(m.outputTokens) || 0), micros: Number(m.chargedMicros) || 0,
  })).sort((a, b) => b.micros - a.micros || b.requests - a.requests);
  const top = list.length > shown + 1 ? list.slice(0, shown) : list;
  const rest = list.slice(top.length);
  const sum = (rows, k) => rows.reduce((n, r) => n + r[k], 0);
  const rows = rest.length ? [...top, { key: 'rest', name: `${rest.length} more models`, requests: sum(rest, 'requests'), tokens: sum(rest, 'tokens'), micros: sum(rest, 'micros'), rest: true }] : top;
  const by = list.some((r) => r.micros > 0) ? 'micros' : 'requests';
  const most = Math.max(0, ...rows.map((r) => r[by]));
  return {
    rows: rows.map((r) => ({ ...r, charged: dollars(r.micros), share: most > 0 ? r[by] / most : 0 })),
    requests: sum(list, 'requests'), tokens: sum(list, 'tokens'), charged: dollars(sum(list, 'micros')),
  };
}

// What paying for a year saves against twelve months, as "Save 17%" ("Save up to 20%" when the plans differ).
export function yearlySaving(plans) {
  const saved = (Array.isArray(plans) ? plans : [])
    .filter((p) => p.priceMonthCents > 0 && typeof p.priceYearCents === 'number')
    .map((p) => Math.round((1 - p.priceYearCents / (12 * p.priceMonthCents)) * 100))
    .filter((x) => x > 0);
  if (!saved.length) return null;
  const most = Math.max(...saved);
  return saved.every((x) => x === most) ? `Save ${most}%` : `Save up to ${most}%`;
}
