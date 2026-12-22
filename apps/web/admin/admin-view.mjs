// What the admin panel shows, from the admin_* functions (supabase/migrations/20261213100000_beta_guard.sql). Pure, so
// it can be tested; admin.mjs puts it on the page. Payments are in cents, AI costs in micro-dollars.

export function money(cents, currency = 'usd') {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '—';
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: String(currency).toUpperCase(), minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

export const micros = (m) => (typeof m === 'number' && Number.isFinite(m) ? money(m / 10_000, 'usd') : '—');
export const count = (n) => (typeof n === 'number' && Number.isFinite(n) ? new Intl.NumberFormat('en').format(n) : '—');
export const percent = (p) => (typeof p === 'number' && Number.isFinite(p) ? `${p.toFixed(1)} %` : '—');
const sumValues = (o) => Object.values(o ?? {}).reduce((a, b) => a + (Number(b) || 0), 0);

export const HOLD_TEXT = {
  unconfirmed: 'E-mail not confirmed',
  blocked_domain: 'Throwaway e-mail domain',
  duplicate: 'Same mailbox as another account',
  daily_limit: "Day's limit of new free accounts",
  admin: 'Held by an admin',
};

// The numbers at the top of the overview.
export function kpis(o) {
  if (!o) return [];
  const usd = o.revenue?.by_currency?.usd;
  const mrr = o.subscriptions?.mrr_cents ?? {};
  const activeSubs = sumValues(o.subscriptions?.by_plan);
  return [
    { label: 'Users', value: count(o.users?.total), hint: `${count(o.users?.new)} new, ${count(o.users?.active)} used AI in ${o.days} days` },
    { label: 'Active subscriptions', value: count(activeSubs), hint: `${count(o.subscriptions?.cancelling)} cancelling at period end` },
    { label: 'Monthly recurring', value: Object.keys(mrr).length ? Object.entries(mrr).map(([c, v]) => money(v, c)).join(' + ') : money(0), hint: 'Active subscriptions, yearly as a twelfth' },
    { label: `Revenue, ${o.days} days`, value: money(usd?.net_cents ?? 0), hint: `${money(usd?.paid_cents ?? 0)} paid, ${money(usd?.refunded_cents ?? 0)} refunded` },
    { label: `AI cost, ${o.days} days`, value: micros(o.ai?.provider_cost_micros), hint: `${micros(o.ai?.free_cost_micros)} of it on Free accounts` },
    { label: 'Margin', value: money(o.margin?.margin_usd_cents ?? 0), hint: o.margin?.margin_percent == null ? 'No revenue yet' : `${percent(o.margin.margin_percent)} of revenue` },
  ];
}

// What needs a look, each with a plain explanation.
export function alerts(o) {
  if (!o) return [];
  const a = o.alerts ?? {};
  const out = [];
  if (a.two_active_subscriptions?.length) out.push(`${a.two_active_subscriptions.length} account(s) pay for two subscriptions at once. Refund one in Stripe's Dashboard.`);
  if (a.past_due) out.push(`${a.past_due} subscription(s) have a failed payment that Stripe is retrying.`);
  if (a.failed_events?.length) out.push(`${a.failed_events.length} Stripe event(s) failed. Stripe retries them; the last error: ${a.failed_events[0].error ?? 'unknown'}.`);
  if (a.test_payments_without_tester) out.push(`${a.test_payments_without_tester} test subscription(s) belong to people who are not testers. They give no credits.`);
  const spent = o.spend_this_month?.provider_micros ?? 0;
  const cap = o.limits?.monthly_cap_micros ?? 0;
  if (cap > 0 && spent >= cap * 0.8) out.push(`AI spending this month is ${micros(spent)} of the ${micros(cap)} cap.`);
  if ((o.revenue?.test_mode_cents ?? 0) > 0) out.push('Revenue includes Stripe test payments (no real money).');
  return out;
}

export function planRows(o) {
  return (o?.per_plan ?? []).map((p) => ({ plan: p.plan, users: count(p.users), revenue: money(p.revenue_cents), aiCost: micros(p.ai_cost_micros), charged: micros(p.charged_micros), margin: money(p.margin_usd_cents) }));
}

export function dailyRows(o) {
  return (o?.daily ?? []).slice().reverse().map((d) => ({ day: String(d.day).slice(0, 10), signups: count(d.signups), revenue: money(d.revenue_cents), aiCost: micros(d.ai_cost_micros) }));
}

export function userRow(u) {
  return {
    id: u.id,
    email: u.email ?? '',
    username: u.username ? `@${u.username}` : '',
    joined: String(u.created_at ?? '').slice(0, 10),
    plan: u.plan,
    subscription: u.subscription ?? '—',
    balance: micros(u.balance_micros),
    paid: money(u.paid_cents ?? 0),
    aiCost: micros(u.ai_cost_30d_micros),
    flags: [u.confirmed ? null : 'unconfirmed', u.tester ? 'tester' : null, u.free_hold ? HOLD_TEXT[u.free_hold] ?? u.free_hold : null].filter(Boolean).join(', '),
  };
}

// The second factor after the password (decision by Philip, 22 Dec: optional for now). An admin with a verified
// authenticator app (TOTP) is asked for its code. Without one, the password is enough and nothing is created: the admin
// can turn it on later from the panel. A factor that was started but never verified does not count and does not stop the
// sign-in; Supabase removes it after a while.
export function secondFactor(user) {
  const totp = (user?.factors ?? []).filter((f) => f?.factor_type === 'totp' && typeof f.id === 'string');
  const verified = totp.find((f) => f.status === 'verified');
  return verified ? { step: 'verify', factorId: verified.id } : { step: 'none' };
}

// Supabase returns the QR code as raw SVG markup ("<svg ..."), not a URL. Used as an img src as it is, the browser asks
// the server for "/admin/<svg ..." and shows a broken image. Raw SVG becomes a data URL; a data URL stays as it is; anything
// else (an http address, script) gives no image, and the admin types the key shown under it instead.
export function qrSource(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (/^data:image\/(svg\+xml|png)[;,]/i.test(v)) return v;
  if (/^<(\?xml|svg)\b/i.test(v)) return `data:image/svg+xml;utf-8,${encodeURIComponent(v)}`;
  return null;
}

// Supabase refuses a second factor with the same name as one the account already has, also one that was never verified
// (mfa_factor_name_conflict). An earlier attempt that was left half done keeps its name for a while, so every attempt
// gets its own name.
export function factorName(now = new Date(), random = Math.random) {
  return `Orqestra admin ${now.toISOString().slice(0, 16).replace('T', ' ')} ${Math.floor(random() * 0x10000).toString(16).padStart(4, '0')}`;
}

// The admin functions answer not_admin to everyone else, and admin_needs_second_factor to an admin signed in with a
// password only (20261218120000_admin_aal2.sql).
export function errorText(message) {
  if (/admin_needs_second_factor/.test(message ?? '')) return 'Sign in again with the code from your authenticator app.';
  if (/not_admin/.test(message ?? '')) return 'This account is not an Orqestra admin.';
  if (/mfa_verification_failed|invalid_code|Invalid TOTP/i.test(message ?? '')) return 'Wrong code. Try the newest code in your authenticator app.';
  if (/invalid_credentials|Invalid login/i.test(message ?? '')) return 'Wrong e-mail or password.';
  if (/mfa_factor_name_conflict/.test(message ?? '')) return 'An earlier attempt to add the app is still open. Wait five minutes and sign in again.';
  if (/too_many_enrolled_mfa_factors/.test(message ?? '')) return 'This account has too many unfinished authenticator apps. Ask Philip to remove them in Supabase (Authentication, Users).';
  return message || 'Something went wrong.';
}
