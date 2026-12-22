import crypto from "node:crypto";
import fs from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { WorkLogPublisher, WorkNotStored, type WorkKind } from "./work-log";

// The traffic guard (supabase/migrations/20261217100000_traffic_guard.sql) on a real backend, with two real test
// accounts that share a test project, through the same client code the app uses (WorkLogPublisher, and the answer
// handling of TeamsService.appendWorkEvent). Writes only test entries into that test project. Run by hand:
//   ORQ_LIVE_A=/path/a.json ORQ_LIVE_B=/path/b.json ORQ_LIVE_PROJECT=<uuid> npx vitest run apps/desktop/src/main/teams/traffic-guard.live.test.ts
// a.json and b.json: {"url", "publishableKey", "email", "password"} of two test accounts. Never real customers.
// Without them it is skipped (CI). Nothing secret is printed.

type Creds = { url: string; publishableKey: string; email: string; password: string };
type Client = { c: Creds; token: string; id: string };
const enabled = Boolean(process.env.ORQ_LIVE_A && process.env.ORQ_LIVE_B && process.env.ORQ_LIVE_PROJECT);
const PROJECT = process.env.ORQ_LIVE_PROJECT ?? "";
const run = `live${Date.now().toString(36)}`;

async function signIn(c: Creds): Promise<Client> {
  const r = await fetch(`${c.url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: c.publishableKey, "content-type": "application/json" }, body: JSON.stringify({ email: c.email, password: c.password }) });
  if (!r.ok) throw new Error(`sign-in failed: ${r.status}`);
  const v = (await r.json()) as { access_token: string; user: { id: string } };
  return { c, token: v.access_token, id: v.user.id };
}
async function rpc<T>(x: Client, fn: string, args: Record<string, unknown>): Promise<T> {
  const r = await fetch(`${x.c.url}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: x.c.publishableKey, authorization: `Bearer ${x.token}`, "content-type": "application/json" }, body: JSON.stringify(args) });
  const text = await r.text();
  if (!r.ok) {
    let message = text;
    try { message = (JSON.parse(text) as { message?: string }).message ?? text; } catch { /* plain text */ }
    throw new Error(message.slice(0, 200));
  }
  return JSON.parse(text) as T;
}
type Answer = { ok?: boolean; stored?: boolean; throttled?: boolean; replayed?: boolean; seq?: number; retry_after_ms?: number };
const append = (x: Client, opId: string, kind: WorkKind, info: Record<string, unknown>) => rpc<Answer>(x, "append_work_event", { p_project_id: PROJECT, p_op_id: opId, p_kind: kind, p_info: info });
// The same handling as TeamsService.appendWorkEvent.
async function appendLikeTheApp(x: Client, opId: string, kind: WorkKind, info: Record<string, unknown>): Promise<void> {
  let answer: Answer;
  try {
    answer = await append(x, opId, kind, info);
  } catch (error) {
    if (/rate_limited/.test((error as Error).message)) throw new WorkNotStored(60_000 - (Date.now() % 60_000) + 1_000);
    throw error;
  }
  if (answer && answer.stored === false) throw new WorkNotStored(Math.max(1_000, Math.min(120_000, Number(answer.retry_after_ms) || 15_000)));
}
type Ev = { seq: number; op_id: string; kind: string; actor: string; info: Record<string, unknown> };
async function eventsSince(x: Client, since: number): Promise<Ev[]> {
  const out: Ev[] = [];
  for (;;) {
    const v = await rpc<{ head: number; events: Ev[] }>(x, "workspace_changes", { p_project_id: PROJECT, p_since: since, p_limit: 1000 });
    out.push(...v.events);
    if (!v.events.length || v.events.at(-1)!.seq >= v.head) return out;
    since = v.events.at(-1)!.seq;
  }
}
const head = async (x: Client) => (await rpc<{ head: number }>(x, "workspace_changes", { p_project_id: PROJECT, p_since: 0, p_limit: 1 })).head;
const done = (task: string) => ({ runId: run, taskId: task, status: "done", done: 1, total: 1, title: "Live check" });
const working = (task: string, step: number) => ({ runId: run, taskId: task, status: "working", done: step % 2, total: 2, title: "Live check" });
const activity = (task: string) => ({ action: "task_done", runId: run, taskId: task, title: "Live check" });

let a: Client;
let b: Client;
beforeAll(async () => {
  if (!enabled) return;
  const read = (f: string) => JSON.parse(fs.readFileSync(f, "utf8")) as Creds;
  [a, b] = await Promise.all([signIn(read(process.env.ORQ_LIVE_A!)), signIn(read(process.env.ORQ_LIVE_B!))]);
});

describe.skipIf(!enabled)("traffic guard on a real backend with two test accounts", () => {
  it("is installed: a second workspace version within 15 seconds is not stored, and the answer says so", async () => {
    const first = await append(a, crypto.randomUUID(), "workspace.version", { version: 1_000_000 + Date.now() % 1000, files: 1 });
    const second = await append(a, crypto.randomUUID(), "workspace.version", { version: 1_000_001 + Date.now() % 1000, files: 1 });
    // first may itself be refused when a version was sent less than 15 s ago; the second never is stored.
    expect(first.ok === true || first.stored === false).toBe(true);
    expect(second).toMatchObject({ ok: false, stored: false, throttled: true });
    expect(second.retry_after_ms).toBeGreaterThan(0);
  });

  it("a critical entry is stored once; sending it again answers with the same entry", async () => {
    const op = crypto.randomUUID();
    const first = await append(a, op, "task.progress", done(`t-${op.slice(0, 6)}`));
    expect(first).toMatchObject({ ok: true, stored: true });
    const again = await append(a, op, "task.progress", done(`t-${op.slice(0, 6)}`));
    expect(again).toMatchObject({ ok: true, stored: true, replayed: true, seq: first.seq });
  });

  it("both members at once: every critical entry of both is stored exactly once, under the right member", async () => {
    const since = await head(a);
    const ops = (who: string) => Array.from({ length: 40 }, (_, i) => ({ op: crypto.randomUUID(), task: `${who}-${i}` }));
    const oa = ops("a"), ob = ops("b");
    await Promise.all([
      Promise.all(oa.map((x) => append(a, x.op, "agent.activity", activity(x.task)))),
      Promise.all(ob.map((x) => append(b, x.op, "agent.activity", activity(x.task)))),
    ]);
    const evs = await eventsSince(b, since);
    for (const x of oa) expect(evs.filter((e) => e.op_id === x.op).map((e) => e.actor)).toEqual([a.id]);
    for (const x of ob) expect(evs.filter((e) => e.op_id === x.op).map((e) => e.actor)).toEqual([b.id]);
  });

  it("running progress over the cap is refused with stored: false, never an error, and the app's outbox keeps it", async () => {
    const answers = await Promise.all(Array.from({ length: 130 }, (_, i) => append(b, crypto.randomUUID(), "task.progress", working(`burst-${i}`, i))));
    expect(answers.every((x) => x.ok === true || x.stored === false)).toBe(true);
    const refused = answers.filter((x) => x.stored === false);
    // 120 a minute per member and project (fewer if this member already sent progress this minute).
    expect(refused.length).toBeGreaterThanOrEqual(10);
    expect(refused.every((x) => x.throttled === true && (x.retry_after_ms ?? 0) > 0)).toBe(true);
  });

  it("the app's outbox sends only under the account an entry was made under, and every critical entry arrives", async () => {
    const since = await head(a);
    let who: "a" | "b" | null = "a";
    const timers: (() => void)[] = [];
    const p = new WorkLogPublisher({
      linkFor: () => null,
      owner: () => (who ? `${new URL(a.c.url).host}|${who === "a" ? a.id : b.id}` : null),
      append: (_pid, opId, kind, info) => appendLikeTheApp(who === "a" ? a : b, opId, kind, info),
      setTimer: (fn) => { timers.push(fn); return 0; },
    });
    const q = (p as unknown as { queue: (projectId: string, opId: string, kind: WorkKind, info: Record<string, unknown>) => void }).queue.bind(p);
    // Made by A, then A signs out and B signs in before anything was sent.
    who = "b";
    const fromA = Array.from({ length: 5 }, () => crypto.randomUUID());
    who = "a";
    const saved = (p as unknown as { flush: () => Promise<void> }).flush;
    (p as unknown as { flush: () => Promise<void> }).flush = async () => undefined;
    for (const op of fromA) q(PROJECT, op, "review.status", { runId: run, taskId: `r-${op.slice(0, 6)}`, status: "approved", title: "Live check", round: 1 });
    (p as unknown as { flush: () => Promise<void> }).flush = saved;
    who = "b";
    await p.flush();
    expect(p.pending()).toBe(5);
    who = null;
    await p.flush();
    expect(p.pending()).toBe(5);
    // A signs in again: A's entries are sent, as A.
    who = "a";
    await p.flush();
    expect(p.pending()).toBe(0);
    const evs = await eventsSince(a, since);
    for (const op of fromA) expect(evs.filter((e) => e.op_id === op).map((e) => e.actor)).toEqual([a.id]);
  });
});
