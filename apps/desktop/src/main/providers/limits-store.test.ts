import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LimitsStore, recordLimits } from "./limits-store.js";
import { EventQueue, type ChatEvent, type ProviderAdapter, type ProviderStatus } from "./types.js";

const status = (provider: "claude" | "codex", limits: ProviderStatus["limits"] = []): ProviderStatus => ({ provider, name: provider, installed: true, version: "1", signedIn: true, plan: null, subscription: true, models: [], limits, problem: null });
const five = { label: "5-hour limit", usedPercent: 30, windowMinutes: 300 };

describe("limits store", () => {
  it("keeps the last limits a reply reported, with their time", () => {
    let t = 1000;
    const store = new LimitsStore(() => t);
    store.record("claude", []);
    expect(store.get("claude")).toBeNull();
    store.record("claude", [five]);
    t = 2000;
    const [claude, codex] = store.merge([status("claude"), status("codex", [{ ...five, usedPercent: 10 }])]);
    expect(claude).toMatchObject({ limits: [five], limitsAt: 1000 });
    // A tool that reports limits in its status check keeps its own, as read just now.
    expect(codex).toMatchObject({ limits: [{ ...five, usedPercent: 10 }], limitsAt: null });
  });

  it("records limits from every completed reply of a wrapped adapter", async () => {
    const store = new LimitsStore();
    const queue = new EventQueue<ChatEvent>();
    const adapter = { id: "claude", status: async () => status("claude"), chat: () => ({ events: queue, stop: () => {} }) } as unknown as ProviderAdapter;
    const handle = recordLimits(adapter, store).chat({ provider: "claude", model: null, effort: null, history: [], text: "hi", cwd: "." });
    queue.push({ type: "delta", text: "a" });
    queue.push({ type: "completed", text: "a", usage: null, limits: [five] });
    queue.end();
    const seen: string[] = [];
    for await (const e of handle.events) seen.push(e.type);
    expect(seen).toEqual(["delta", "completed"]);
    expect(store.get("claude")?.limits).toEqual([five]);
  });

  it("keeps the other window and the values across a restart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-limits-"));
    const file = path.join(dir, "limits.json");
    const week = { ...five, label: "7-day limit", windowMinutes: 10080, usedPercent: 40 };
    const a = new LimitsStore(() => 5);
    a.persistTo(file);
    a.record("claude", [week]);
    a.record("claude", [{ ...five, usedPercent: 12 }]);
    expect(a.get("claude")?.limits.map((l) => l.label).sort()).toEqual(["5-hour limit", "7-day limit"].sort());
    const b = new LimitsStore();
    b.persistTo(file);
    expect(b.get("claude")?.limits).toHaveLength(2);
    expect(b.get("claude")?.at).toBe(5);
    fs.writeFileSync(file, "not json");
    expect(() => new LimitsStore().persistTo(file)).not.toThrow();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});


it("sparar ett kvotfel utan procentsvar och släpper det vid återställning eller ett lyckat svar", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-limit-failed-"));
  try {
    let now = 1000;
    const file = path.join(dir, "limits.json");
    const store = new LimitsStore(() => now); store.persistTo(file); store.exhausted("claude", 10);
    expect(store.left()).toEqual({ claude: 0 });
    const next = new LimitsStore(() => now); next.persistTo(file); expect(next.left()).toEqual({ claude: 0 });
    now = 11000; expect(store.left()).toEqual({});
    store.exhausted("claude"); expect(store.left()).toEqual({ claude: 0 });
    store.record("claude", []); expect(store.left()).toEqual({});
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it("guards each dispatch, isolates model limits and accepts a confirmed reset", async () => {
  const store = new LimitsStore();
  let calls = 0;
  let metered = false;
  const adapter = recordLimits<ProviderAdapter>({id:"claude",status:async()=>status("claude"),
    chat:()=>{ calls++; const q = new EventQueue<ChatEvent>(); q.end(); return {events:q,stop(){}}; }
  },store,()=>metered);
  const ask = (model:string) => adapter.chat({provider:"claude",model,effort:null,history:[],text:"fixture",cwd:"."});
  store.exhausted("claude", null, "opus");
  ask("opus"); ask("sonnet");
  expect(calls).toBe(1);
  store.record("claude",[{...five, model:"opus"}]);
  ask("opus");
  expect(calls).toBe(2);
  store.exhausted("claude");
  ask("sonnet");
  expect(calls).toBe(2);
  store.record("claude",[five]);
  ask("sonnet");
  metered = true;
  ask("sonnet");
  expect(calls).toBe(3);
  store.setMetered(true);
  ask("sonnet");
  store.setMetered(false);
  ask("sonnet");
  expect(calls).toBe(4);
});

describe("a limit of a connection (an API key or the person's own server)", () => {
  const id = "conn_abcdefghij12";
  it("lasts a minute without a reset, keeps a reset the provider named, and is lifted by an answer", async () => {
    let now = 1_000_000;
    const store = new LimitsStore(() => now);
    let calls = 0;
    let answer: ChatEvent = { type: "failed", reason: "usage_limit", message: "Rate limit reached.", text: "" };
    const adapter = recordLimits<ProviderAdapter>({ id, status: async () => status("claude"),
      chat: () => { calls++; const q = new EventQueue<ChatEvent>(); q.push(answer); q.end(); return { events: q, stop() {} }; } }, store);
    const ask = async () => { for await (const event of adapter.chat({ provider: id, model: null, effort: null, history: [], text: "fixture", cwd: "." }).events) void event; };
    await ask();
    expect(store.limit(id)).toEqual({ reset: 1060 });
    await ask();
    expect(calls).toBe(1);
    now += 61_000;
    answer = { type: "completed", text: "ok", usage: null, limits: [] };
    await ask();
    expect(calls).toBe(2);
    expect(store.limit(id)).toBeNull();
    answer = { type: "failed", reason: "usage_limit", message: "", text: "", resetsAt: 1081 };
    await ask();
    expect(store.limit(id)).toEqual({ reset: 1081 });
  });

  it("drops a block with no end that an older version saved, but keeps the others", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-limit-conn-"));
    try {
      const file = path.join(dir, "limits.json");
      fs.writeFileSync(file, JSON.stringify({ __routes: { [id]: null, [`${id}/some-model`]: null, conn_abcdefghij34: 2000, claude: null } }));
      const store = new LimitsStore(() => 1_000_000);
      store.persistTo(file);
      expect(store.limit(id)).toBeNull();
      expect(store.limit(id, "some-model")).toBeNull();
      expect(store.limit("conn_abcdefghij34")).toEqual({ reset: 2000 });
      expect(store.limit("claude")).toEqual({ reset: null });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("a limit that named no end", () => {
  const HOUR = 3_600_000;
  it("lets the tool be asked again after an hour, and a refused try in between does not move that time", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-limit-open-"));
    try {
      let now = 1_000_000;
      const file = path.join(dir, "limits.json");
      const store = new LimitsStore(() => now);
      store.persistTo(file);
      store.exhausted("claude", null);
      now += HOUR / 2;
      expect(store.limit("claude")).toEqual({ reset: null });
      // The chat reports the store's own refusal back to it.
      store.exhausted("claude", null);
      const restarted = new LimitsStore(() => now);
      restarted.persistTo(file);
      now += HOUR / 2;
      for (const s of [store, restarted]) {
        expect(s.limit("claude")).toBeNull();
        expect(s.left()).toEqual({});
      }
      // Asked again and refused by the provider: a new hour.
      store.exhausted("claude", null);
      expect(store.limit("claude")).toEqual({ reset: null });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("does the same for a full window without a reset time", () => {
    let now = 1_000_000;
    const store = new LimitsStore(() => now);
    store.record("claude", [{ ...five, usedPercent: 100 }]);
    expect(store.limit("claude")).toEqual({ reset: null });
    expect(store.left()).toEqual({ claude: 0 });
    now += HOUR;
    expect(store.limit("claude")).toBeNull();
    expect(store.left()).toEqual({});
  });
});

it("applies one model's limit to its full name too, and to no other model", () => {
  const store = new LimitsStore(() => 1_000_000);
  store.exhausted("claude", 2000, "opus");
  expect(store.limit("claude", "claude-opus-5-5")).toEqual({ reset: 2000 });
  expect(store.limit("claude", "claude-sonnet-5-5")).toBeNull();
  const windows = new LimitsStore(() => 1_000_000);
  windows.record("claude", [{ ...five, usedPercent: 100, resetsAt: 2000, model: "sonnet" }]);
  expect(windows.limit("claude", "claude-sonnet-5-5")).toEqual({ reset: 2000 });
  expect(windows.limit("claude", "opus")).toBeNull();
});

describe("a limit with no end, once its hour is over", () => {
  const HOUR = 3_600_000;
  it("does not come back when a finished reply reports only another window", () => {
    let now = 1_000_000;
    const store = new LimitsStore(() => now);
    store.record("claude", [{ ...five, usedPercent: 100, resetsAt: null }]);
    now += HOUR;
    store.record("claude", [{ ...five, label: "7-day limit", usedPercent: 30, resetsAt: 99_999 }]);
    expect(store.limit("claude")).toBeNull();
    expect(store.left()).toEqual({ claude: 70 });
  });

  it("does not start again under the model's full name", () => {
    let now = 1_000_000;
    const store = new LimitsStore(() => now);
    store.exhausted("claude", null, "opus");
    now += HOUR - 1;
    // The store's own refusal names the model the request asked for.
    store.exhausted("claude", null, "claude-opus-5-5");
    now += 1;
    expect(store.limit("claude", "claude-opus-5-5")).toBeNull();
  });
});
