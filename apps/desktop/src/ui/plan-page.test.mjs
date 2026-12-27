import { describe, expect, it } from 'vitest';
import { dayText, planButton, planLine, planState, usageRows, yearlySaving } from './plan-page.mjs';

describe('dayText', () => {
  it('writes a day in words, and a date without a time is that day everywhere', () => {
    expect(dayText('2026-12-01')).toBe('December 1');
    expect(dayText('2026-12-18T17:31:49+00:00')).toMatch(/^December 1[89]$/);
    expect(dayText('2027-01-18T17:31:49+00:00', { year: true })).toMatch(/^January 1[89], 2027$/);
    expect(dayText('')).toBeNull();
    expect(dayText('not a day')).toBeNull();
    expect(dayText(null)).toBeNull();
  });
});

describe('planState', () => {
  it('names the subscription in a word or two, and gives Free none', () => {
    expect(planState({ subscription: { plan: 'max', status: 'active' } })).toBeNull();
    expect(planState({ subscription: { plan: 'max', status: 'trialing' } })).toEqual({ text: 'Trial', tone: 'is-ready' });
    expect(planState({ subscription: { plan: 'max', status: 'active', cancelAtPeriodEnd: true } })).toEqual({ text: 'Ending', tone: 'is-off' });
    expect(planState({ subscription: { plan: 'max', status: 'past_due' } })).toEqual({ text: 'Payment due', tone: 'is-warn' });
    expect(planState({ subscription: { plan: 'max', status: 'canceled' } })).toBeNull();
    expect(planState({ plan: 'free', subscription: null })).toBeNull();
    expect(planState(null)).toBeNull();
  });
});

describe('planButton', () => {
  const plans = [
    { id: 'free', name: 'Free', monthlyMicros: 1_000_000, priceMonthCents: 0, currency: 'usd', checkout: false },
    { id: 'pro', name: 'Pro', monthlyMicros: 20_000_000, priceMonthCents: 2000, currency: 'usd', checkout: true },
  ];
  it('offers Upgrade as the main button on Free, Change plan with a subscription, and only the plans when nothing can be bought', () => {
    expect(planButton({ plan: 'free', plans, balanceMicros: 500_000 })).toEqual({ label: 'Upgrade', primary: true });
    expect(planButton({ plan: 'free', plans, balanceMicros: 500_000 }, { canPay: false })).toEqual({ label: 'See plans', primary: false });
    expect(planButton({ plan: 'free', plans: [{ ...plans[1], checkout: false }], balanceMicros: 0 })).toEqual({ label: 'See plans', primary: false });
    const sub = { plan: 'pro', status: 'active' };
    const big = [...plans, { id: 'max', name: 'Max', monthlyMicros: 100_000_000, priceMonthCents: 10000, currency: 'usd', checkout: true }];
    expect(planButton({ plan: 'pro', plans: big, subscription: sub, balanceMicros: 3_000_000 })).toEqual({ label: 'Change plan', primary: false });
    // Credits used up with a bigger plan to move to: Change plan becomes the main button.
    expect(planButton({ plan: 'pro', plans: big, subscription: sub, balanceMicros: 0 })).toEqual({ label: 'Change plan', primary: true });
    expect(planButton(null)).toBeNull();
  });
});

describe('planLine', () => {
  const sub = { plan: 'max', status: 'active', interval: 'month', periodEnd: '2027-01-18T17:31:49+00:00' };
  it('says how the plan is paid and when it renews, without repeating its name', () => {
    expect(planLine({ subscription: sub }).text).toMatch(/^Paid monthly · Renews on January 1[89], 2027$/);
    expect(planLine({ subscription: { ...sub, interval: 'year', periodEnd: '' } }).text).toBe('Paid yearly');
  });
  it('says when a cancelled plan ends, and what happens when a payment fails or the plan has ended', () => {
    expect(planLine({ subscription: { ...sub, cancelAtPeriodEnd: true } }).text).toMatch(/^Ends on January 1[89], 2027\. After that you are on Free\.$/);
    expect(planLine({ subscription: { ...sub, status: 'past_due' } })).toMatchObject({ tone: 'is-warning', text: expect.stringMatching(/payment did not go through/) });
    expect(planLine({ subscription: { plan: 'pro', status: 'canceled' } }).text).toBe('Your Pro subscription has ended. You are on Free.');
  });
  it('on Free: why the credits are held back, or when they fill up again', () => {
    expect(planLine({ plan: 'free', freeHold: 'unconfirmed', plans: [], periodStart: '2026-12-01' }).text).toMatch(/Confirm your email/);
    // January 1 in Europe, December 31 west of UTC: the person's own day.
    expect(planLine({ plan: 'free', plans: [], periodStart: '2026-12-01' }).text).toMatch(/^Free credits fill up again on (January 1|December 31)$/);
    expect(planLine(null)).toBeNull();
  });
});

describe('usageRows', () => {
  const m = (model, requests, chargedMicros, provider = 'p') => ({ provider, model, requests, inputTokens: 100, outputTokens: 20, chargedMicros });
  it('puts the costliest model first and sizes each bar against it', () => {
    const u = usageRows([m('cloudflare-llama-3.3-70b', 5, 0), m('claude-sonnet-5-5', 1, 20_000), m('gemini-3.8-flash', 2, 30_000)]);
    expect(u.rows.map((r) => [r.name, r.charged, r.share])).toEqual([
      ['Gemini 3.8 Flash', '$0.03', 1], [expect.stringMatching(/Sonnet 5\.5/), '$0.02', 20_000 / 30_000], [expect.stringMatching(/Llama 3\.3 70B/i), '$0.00', 0],
    ]);
    expect(u).toMatchObject({ requests: 8, tokens: 360, charged: '$0.05' });
    expect(u.rows[0]).toMatchObject({ requests: 2, tokens: 120 });
  });
  it('sizes the bars by requests when nothing cost anything', () => {
    expect(usageRows([m('a', 1, 0), m('b', 4, 0)]).rows.map((r) => [r.name, r.share])).toEqual([['B', 1], ['A', 0.25]]);
  });
  it('sums up the rest in one row when there are many models, but never "1 more model"', () => {
    const many = [1, 2, 3, 4, 5, 6, 7].map((n) => m(`model-${n}`, n, n * 1000));
    const u = usageRows(many);
    expect(u.rows).toHaveLength(6);
    expect(u.rows[5]).toMatchObject({ key: 'rest', name: '2 more models', requests: 3, micros: 3000, rest: true });
    expect(usageRows(many.slice(0, 6)).rows.some((r) => r.rest)).toBe(false);
  });
  it('is empty without usage', () => {
    expect(usageRows(null)).toEqual({ rows: [], requests: 0, tokens: 0, charged: '$0.00' });
  });
});

describe('yearlySaving', () => {
  const plan = (month, year) => ({ priceMonthCents: month, priceYearCents: year });
  it('says what a year saves against twelve months', () => {
    expect(yearlySaving([plan(0, 0), plan(2000, 20000), plan(10000, 100000), plan(30000, 300000)])).toBe('Save 17%');
    expect(yearlySaving([plan(2000, 20000), plan(1000, 9600)])).toBe('Save up to 20%');
    expect(yearlySaving([plan(0, 0), plan(2000, null)])).toBeNull();
    expect(yearlySaving([plan(2000, 24000)])).toBeNull();
    expect(yearlySaving(undefined)).toBeNull();
  });
});
