// Statistics for the product suite (run-suite.mjs, suite-report.mjs): Wilson intervals for win rates, a seeded
// bootstrap over tasks, medians and quartiles, Bradley–Terry strengths from pairwise verdicts, the Pareto front of
// quality against cost, and the success criterion in docs/ai-arkitektur-rotorsaker.md (Fas 2). Plain Node.

// Wilson score interval for k successes in n trials (k may be fractional: a tie counts as half a win).
export function wilson(k, n, z = 1.96) {
  if (!n) return { p: null, low: null, high: null, n: 0 };
  const p = k / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { p, low: Math.max(0, centre - half), high: Math.min(1, centre + half), n };
}

// A small seeded generator (mulberry32), so a report computed twice gives the same bootstrap interval.
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function quantile(xs, q) {
  const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}
export const medianOf = (xs) => quantile(xs, 0.5);
// Median and interquartile range: { median, q1, q3, n }.
export function medianIqr(xs) {
  const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x));
  return { median: quantile(v, 0.5), q1: quantile(v, 0.25), q3: quantile(v, 0.75), n: v.length };
}

// Bootstrap over tasks: each task gives one value (a win rate); tasks are drawn with replacement and the mean taken.
// With one task the interval is that task's value: the report then says the bootstrap needs more tasks.
export function bootstrapMean(values, { iters = 2000, seed = 7, level = 0.95 } = {}) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x));
  if (!v.length) return { mean: null, low: null, high: null, tasks: 0 };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  if (v.length === 1) return { mean, low: mean, high: mean, tasks: 1 };
  const next = rng(seed);
  const means = [];
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let j = 0; j < v.length; j++) s += v[Math.floor(next() * v.length)];
    means.push(s / v.length);
  }
  return { mean, low: quantile(means, (1 - level) / 2), high: quantile(means, 1 - (1 - level) / 2), tasks: v.length };
}

// Pairwise verdicts [{ a, b, winner: a | b | "tie" } or { a, b, share }] to each arm's wins against each other arm (ties half a win).
export function pairwiseTable(verdicts) {
  const t = {};
  const add = (x, y, w) => { t[x] ??= {}; t[x][y] ??= { wins: 0, n: 0 }; t[x][y].wins += w; t[x][y].n += 1; };
  for (const v of verdicts) {
    if (!v || v.a === v.b || (!v.winner && typeof v.share !== "number")) continue;
    // share: a's part of the win when several votes were combined (run-suite.mjs: both orders, both judges).
    const wa = typeof v.share === "number" ? Math.min(1, Math.max(0, v.share)) : v.winner === v.a ? 1 : v.winner === "tie" ? 0.5 : v.winner === v.b ? 0 : null;
    if (wa === null) continue;
    add(v.a, v.b, wa); add(v.b, v.a, 1 - wa);
  }
  return t;
}

// An arm's win rate against one other arm (or all others), with its Wilson interval.
export function winRate(table, arm, against = null) {
  let wins = 0, n = 0;
  for (const [other, r] of Object.entries(table[arm] ?? {})) {
    if (against && other !== against) continue;
    wins += r.wins; n += r.n;
  }
  return wilson(wins, n);
}

// Bradley–Terry strengths by the minorisation–maximisation algorithm (Hunter 2004). Ties count as half a win each way,
// and every pair gets a small prior (half a win each) so an arm that never won still has a finite strength. The
// strengths are scaled to sum to 1: an arm's share of "the best product".
export function bradleyTerry(verdicts, { iters = 200, prior = 0.5 } = {}) {
  const table = pairwiseTable(verdicts);
  const arms = [...new Set(verdicts.flatMap((v) => [v.a, v.b]).filter(Boolean))].sort();
  if (arms.length < 2) return Object.fromEntries(arms.map((a) => [a, 1]));
  const w = Object.fromEntries(arms.map((a) => [a, 0]));
  const n = {};
  for (const a of arms) for (const b of arms) if (a !== b) {
    const r = table[a]?.[b] ?? { wins: 0, n: 0 };
    w[a] += r.wins + prior;
    (n[a] ??= {})[b] = r.n + 2 * prior;
  }
  let p = Object.fromEntries(arms.map((a) => [a, 1 / arms.length]));
  for (let it = 0; it < iters; it++) {
    const next = {};
    for (const a of arms) {
      let d = 0;
      for (const b of arms) if (a !== b) d += n[a][b] / (p[a] + p[b]);
      next[a] = d > 0 ? w[a] / d : p[a];
    }
    const sum = Object.values(next).reduce((x, y) => x + y, 0);
    for (const a of arms) next[a] /= sum;
    p = next;
  }
  return p;
}

// The Pareto front: points not beaten by another that is at least as good and at most as costly (and better in one).
export function paretoFront(points) {
  const ok = points.filter((p) => Number.isFinite(p.quality) && Number.isFinite(p.cost));
  return points.map((p) => ({
    ...p,
    pareto: ok.includes(p) && !ok.some((q) => q !== p && q.quality >= p.quality && q.cost <= p.cost && (q.quality > p.quality || q.cost < p.cost)),
  }));
}

// The Fas 2 goal: an Orqestra arm beats the best single arm with a lower 95 % bound above 50 %, at most 1.2 times its
// cost. "insufficient data" when there are too few decisive comparisons or no cost for either side; the reason says which.
export function successCriterion({ verdicts, costs, orqArms, singleArms, minComparisons = 6, minLowerBound = 0.5, maxCostRatio = 1.2 }) {
  const table = pairwiseTable(verdicts);
  const strength = bradleyTerry(verdicts);
  const candidates = singleArms.filter((a) => table[a]);
  if (!candidates.length) return { verdict: "insufficient data", why: "No pairwise verdicts for a single arm.", results: [] };
  const best = [...candidates].sort((a, b) => (strength[b] ?? 0) - (strength[a] ?? 0))[0];
  const results = orqArms.map((arm) => {
    const wr = winRate(table, arm, best);
    const ratio = Number.isFinite(costs[arm]) && Number.isFinite(costs[best]) && costs[best] > 0 ? costs[arm] / costs[best] : null;
    let verdict, why;
    if (wr.n < minComparisons) { verdict = "insufficient data"; why = `${wr.n} comparisons with ${best} (at least ${minComparisons} needed).`; }
    else if (ratio === null) { verdict = "insufficient data"; why = `No median cost for ${!Number.isFinite(costs[arm]) ? arm : best}.`; }
    else if (wr.low > minLowerBound && ratio <= maxCostRatio) { verdict = "pass"; why = `Lower bound ${(wr.low * 100).toFixed(1)} % > ${minLowerBound * 100} % at ${ratio.toFixed(2)}× the cost.`; }
    else { verdict = "fail"; why = `${wr.low > minLowerBound ? "" : `Lower bound ${(wr.low * 100).toFixed(1)} % is not above ${minLowerBound * 100} %. `}${ratio <= maxCostRatio ? "" : `Cost ${ratio.toFixed(2)}× is above ${maxCostRatio}×.`}`.trim(); }
    return { arm, against: best, winRate: wr, costRatio: ratio, verdict, why };
  });
  const verdict = results.some((r) => r.verdict === "pass") ? "pass" : results.every((r) => r.verdict === "insufficient data") ? "insufficient data" : "fail";
  return { verdict, best, results };
}
