/* global document, window, Node */
// The admin panel's page: sign-in with a password and then an authenticator app (kept in this tab's memory only, never
// stored), the overview and the people. All numbers come from the admin_* database functions, which refuse anyone who
// is not in private.admins and, from 20261218120000_admin_aal2.sql, an admin whose session has no second factor (AAL2).
// The database decides; this page only leads the admin through the steps. Refunds, prices and products are changed in
// Stripe's Dashboard, not here.
import { HOLD_TEXT, alerts, dailyRows, errorText, factorName, kpis, planRows, qrSource, secondFactor, userRow } from './admin-view.mjs';

const config = window.__ORQESTRA_WEB__ ?? {};
// Tells the web server to leave this page's session out of the app's HttpOnly cookie (another account may be signed in
// to the app in this browser).
const MEMORY = { 'x-orqestra-session': 'memory' };
let session = null;

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'onclick' || k === 'onsubmit' || k === 'onchange') node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  for (const child of [].concat(children)) if (child !== null && child !== undefined && child !== '') node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}

async function authCall(path, body, access, method = 'POST') {
  const headers = { apikey: config.publishableKey, 'content-type': 'application/json', ...MEMORY, ...(access ? { authorization: `Bearer ${access}` } : {}) };
  const res = await fetch(`/supabase/auth/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_code || data.msg || data.error_description || `Sign-in failed (${res.status}).`);
  return data;
}

async function auth(path, body, access) {
  const data = await authCall(path, body, access);
  return { access: data.access_token, refresh: data.refresh_token, expires: Date.now() + (data.expires_in ?? 3600) * 1000, email: data.user?.email ?? '' };
}

async function token() {
  if (!session) throw new Error('Sign in first.');
  if (session.expires - 60_000 < Date.now()) session = { ...(await auth('token?grant_type=refresh_token', { refresh_token: session.refresh })), email: session.email, twoStep: session.twoStep };
  return session.access;
}

async function rpc(fn, args = {}) {
  const res = await fetch(`/supabase/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: config.publishableKey, authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message || `Request failed (${res.status}).`);
  return data;
}

const app = document.getElementById('admin');
const show = (...nodes) => app.replaceChildren(...nodes);
const problem = (error) => el('p', { class: 'error', role: 'alert' }, errorText(error?.message));

function signInView(message) {
  const email = el('input', { type: 'email', name: 'email', autocomplete: 'username', required: true, placeholder: 'E-mail' });
  const password = el('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true, placeholder: 'Password' });
  const form = el('form', {
    class: 'signin',
    onsubmit: async (event) => {
      event.preventDefault();
      try {
        const first = await auth('token?grant_type=password', { email: email.value.trim(), password: password.value });
        password.value = '';
        await factorStep(first);
      } catch (error) {
        show(signInView(error));
      }
    },
  }, [el('h1', {}, 'Orqestra admin'), email, password, el('button', { type: 'submit' }, 'Sign in'), message ? problem(message) : null]);
  return form;
}

// Step two, only for an admin who has turned on an authenticator app: its code. Without a verified app the password
// session is used (two-step sign-in is optional for now, decision by Philip 22 Dec). Nothing is created at sign-in.
async function factorStep(first) {
  const user = await authCall('user', null, first.access, 'GET');
  const next = secondFactor(user);
  if (next.step === 'none') {
    session = { ...first, twoStep: false };
    await overview(30);
    return;
  }
  codeForm(first, next.factorId, null, 'Cancel', () => show(signInView()));
}

// The code form, for signing in with an app and for confirming a newly added one. A good code gives a session with
// both factors (AAL2), which replaces the password session.
function codeForm(from, factorId, setup, cancelText, onCancel) {
  const code = el('input', { type: 'text', name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxlength: 6, required: true, placeholder: '6-digit code' });
  const form = el('form', {
    class: 'signin',
    onsubmit: async (event) => {
      event.preventDefault();
      try {
        const challenge = await authCall(`factors/${factorId}/challenge`, {}, from.access);
        session = { ...(await auth(`factors/${factorId}/verify`, { challenge_id: challenge.id, code: code.value.trim() }, from.access)), email: from.email, twoStep: true };
        await overview(30);
      } catch (error) {
        code.value = '';
        form.querySelector('.error')?.remove();
        form.append(problem(error));
      }
    },
  }, [el('h1', {}, 'Orqestra admin'), el('p', { class: 'muted' }, from.email), setup, code, el('button', { type: 'submit' }, 'Verify'),
    el('button', { type: 'button', class: 'link', onclick: onCancel }, cancelText)]);
  show(form);
  code.focus();
}

// Optional: an admin signed in with the password adds an authenticator app. Only when they click the button, and the
// app counts only once a code from it is verified. Cancelling leaves the panel as it was.
async function turnOnTwoStep() {
  try {
    const from = { ...session, access: await token() };
    const enrolled = await authCall('factors', { factor_type: 'totp', friendly_name: factorName() }, from.access);
    const qr = qrSource(enrolled.totp?.qr_code);
    const setup = el('div', { class: 'enroll' }, [
      el('p', {}, 'Add Orqestra to your authenticator app (for example 1Password, Google Authenticator or Authy): scan the code, or type the key. Then enter the 6-digit code it shows.'),
      qr ? el('img', { src: qr, alt: 'QR code for your authenticator app', width: 180, height: 180 }) : null,
      el('code', { class: 'secret' }, enrolled.totp?.secret ?? ''),
    ]);
    codeForm(from, enrolled.id, setup, 'Not now', () => overview(30));
  } catch (error) {
    show(nav('overview'), problem(error));
  }
}

function nav(active) {
  return el('header', { class: 'bar' }, [
    el('strong', {}, 'Orqestra admin'),
    el('nav', {}, [
      el('button', { class: active === 'overview' ? 'on' : '', onclick: () => overview(30) }, 'Overview'),
      el('button', { class: active === 'users' ? 'on' : '', onclick: () => users('') }, 'People'),
    ]),
    el('span', { class: 'muted' }, session?.email ?? ''),
    session && !session.twoStep ? el('button', { class: 'link', onclick: () => turnOnTwoStep() }, 'Turn on two-step sign-in') : null,
    el('button', { onclick: () => { session = null; show(signInView()); } }, 'Sign out'),
  ]);
}

function table(columns, rows, onRow) {
  return el('table', {}, [
    el('thead', {}, el('tr', {}, columns.map(([, label]) => el('th', {}, label)))),
    el('tbody', {}, rows.map((r) => el('tr', onRow ? { class: 'link', onclick: () => onRow(r) } : {}, columns.map(([key]) => el('td', {}, r[key]))))),
  ]);
}

async function overview(days) {
  show(nav('overview'), el('p', { class: 'muted' }, 'Loading…'));
  let o;
  try {
    o = await rpc('admin_overview', { p_days: days });
  } catch (error) {
    if (/not_admin|admin_needs_second_factor|JWT|token/i.test(error.message)) session = null;
    show(session ? nav('overview') : signInView(error), session ? problem(error) : '');
    return;
  }
  const period = el('select', { onchange: (e) => overview(Number(e.target.value)) }, [7, 30, 90, 365].map((d) => el('option', { value: d, selected: d === days }, `Last ${d} days`)));
  const warn = alerts(o);
  show(
    nav('overview'),
    el('div', { class: 'head' }, [el('h1', {}, 'Overview'), period]),
    el('section', { class: 'kpis' }, kpis(o).map((k) => el('div', { class: 'kpi' }, [el('span', { class: 'muted' }, k.label), el('strong', {}, k.value), el('small', { class: 'muted' }, k.hint)]))),
    warn.length ? el('section', { class: 'alerts' }, [el('h2', {}, 'Needs a look'), el('ul', {}, warn.map((w) => el('li', {}, w)))]) : el('p', { class: 'muted' }, 'Nothing needs a look.'),
    el('h2', {}, 'By plan'),
    table([['plan', 'Plan'], ['users', 'Accounts'], ['revenue', 'Revenue'], ['aiCost', 'AI cost'], ['charged', 'Credits used'], ['margin', 'Margin']], planRows(o)),
    el('h2', {}, 'By day'),
    table([['day', 'Day'], ['signups', 'New accounts'], ['revenue', 'Revenue'], ['aiCost', 'AI cost']], dailyRows(o)),
    el('p', { class: 'muted small' }, `Free accounts held: ${Object.entries(o.users?.free_held ?? {}).map(([k, v]) => `${HOLD_TEXT[k] ?? k}: ${v}`).join(', ') || 'none'}. Testers: ${o.users?.testers ?? 0}. New free accounts a day: ${o.limits?.free_claims_per_day ?? '—'}.`),
  );
}

async function users(search) {
  const box = el('input', { type: 'search', value: search, placeholder: 'E-mail, username or id' });
  const form = el('form', { class: 'search', onsubmit: (e) => { e.preventDefault(); void users(box.value.trim()); } }, [box, el('button', { type: 'submit' }, 'Search')]);
  show(nav('users'), el('h1', {}, 'People'), form, el('p', { class: 'muted' }, 'Loading…'));
  try {
    const list = await rpc('admin_users', { p_search: search || null, p_limit: 100, p_offset: 0 });
    show(nav('users'), el('h1', {}, 'People'), form,
      list.length ? table([['email', 'E-mail'], ['username', 'Username'], ['joined', 'Joined'], ['plan', 'Plan'], ['subscription', 'Subscription'], ['balance', 'Credits left'], ['paid', 'Paid'], ['aiCost', 'AI cost 30 d'], ['flags', 'Notes']], list.map(userRow), (r) => person(r.id))
        : el('p', { class: 'muted' }, 'No one found.'));
  } catch (error) {
    show(nav('users'), el('h1', {}, 'People'), form, problem(error));
  }
}

async function person(id) {
  show(nav('users'), el('p', { class: 'muted' }, 'Loading…'));
  let d;
  try {
    d = await rpc('admin_user', { p_user: id });
  } catch (error) {
    show(nav('users'), problem(error));
    return;
  }
  const act = async (fn, args, question) => {
    if (!window.confirm(question)) return;
    try {
      await rpc(fn, args);
      await person(id);
    } catch (error) {
      app.append(problem(error));
    }
  };
  const u = d.user ?? {};
  const a = d.account ?? {};
  show(
    nav('users'),
    el('h1', {}, u.email ?? id),
    el('p', { class: 'muted' }, `${u.username ? `@${u.username} · ` : ''}joined ${String(u.created_at ?? '').slice(0, 10)} · ${u.confirmed ? 'e-mail confirmed' : 'e-mail not confirmed'}`),
    el('section', { class: 'kpis' }, [
      ['Plan', a.plan ?? 'free'], ['Credits left', `$${((a.balance_micros ?? 0) / 1e6).toFixed(2)}`], ['Free credits', a.free_hold ? HOLD_TEXT[a.free_hold] ?? a.free_hold : 'Given'], ['Stripe test payments', u.tester ? 'Allowed (tester)' : 'Not allowed'],
    ].map(([label, value]) => el('div', { class: 'kpi' }, [el('span', { class: 'muted' }, label), el('strong', {}, value)]))),
    el('div', { class: 'actions' }, [
      el('button', { onclick: () => act('admin_set_tester', { p_user: id, p_on: !u.tester }, u.tester ? 'Stop this account paying in test mode?' : 'Let this account pay in Stripe test mode and get credits from it?') }, u.tester ? 'Remove tester' : 'Make tester'),
      el('button', { onclick: () => act('admin_hold_free', { p_user: id, p_hold: a.free_hold !== 'admin' }, a.free_hold === 'admin' ? 'Give Free credits back to this account?' : 'Take this account\'s Free credits (paid plans are not affected)?') }, a.free_hold === 'admin' ? 'Give free credits back' : 'Hold free credits'),
      el('span', { class: 'muted small' }, 'Refunds and plan changes: in Stripe\'s Dashboard.'),
    ]),
    el('h2', {}, 'Subscriptions'),
    table([['subscription_id', 'Id'], ['plan', 'Plan'], ['billing_interval', 'Interval'], ['status', 'Status'], ['period_end', 'Period ends']], (d.subscriptions ?? []).map((s) => ({ ...s, period_end: String(s.period_end).slice(0, 10) }))),
    el('h2', {}, 'Payments'),
    table([['id', 'Id'], ['kind', 'Kind'], ['amount', 'Amount'], ['mode', 'Mode'], ['paid_at', 'When']], (d.payments ?? []).map((p) => ({ ...p, amount: (p.amount_cents / 100).toFixed(2) + ' ' + String(p.currency).toUpperCase(), paid_at: String(p.paid_at).slice(0, 16).replace('T', ' ') }))),
    el('h2', {}, 'Credit ledger (last 50)'),
    table([['created_at', 'When'], ['kind', 'Kind'], ['micros', 'Change'], ['balance_after', 'Balance'], ['source_id', 'Source']], (d.ledger ?? []).map((l) => ({ ...l, created_at: String(l.created_at).slice(0, 16).replace('T', ' '), micros: `$${(l.micros / 1e6).toFixed(2)}`, balance_after: `$${(l.balance_after / 1e6).toFixed(2)}` }))),
    el('h2', {}, 'AI use, 30 days'),
    table([['provider', 'Provider'], ['model', 'Model'], ['requests', 'Requests'], ['cost', 'AI cost'], ['charged', 'Charged']], (d.usage ?? []).map((x) => ({ ...x, cost: `$${(x.cost_micros / 1e6).toFixed(4)}`, charged: `$${(x.charged_micros / 1e6).toFixed(4)}` }))),
  );
}

show(config.publishableKey ? signInView() : el('p', { class: 'error' }, 'The site is not configured.'));
