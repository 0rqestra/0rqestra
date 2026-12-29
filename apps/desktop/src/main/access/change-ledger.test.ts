import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeLedger, MAX_DETAILS, type DetailEntry } from "./change-ledger";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-ledger-")); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

const entry = (n: number, text = `answer ${n}`): DetailEntry => ({ at: "2026-01-01T00:00:00.000Z", taskId: "t1", kind: "work", text });
const texts = (ledger: ChangeLedger, runId: string) => (ledger.runRecord("p1", runId).details ?? []).map((d) => d.text);
const main = () => fs.readFileSync(path.join(dir, "p1.json"), "utf8");
const logs = () => { try { return fs.readdirSync(path.join(dir, "p1.details")); } catch { return []; } };

describe("a run's detailed log", () => {
  it("does not make every event of a run rewrite the logs of the runs before it", () => {
    const ledger = new ChangeLedger(dir);
    for (let run = 0; run < 10; run++) for (let i = 0; i < 20; i++) ledger.detail("p1", `old${run}`, entry(i, "x".repeat(3000)));
    const write = vi.spyOn(fs, "writeFileSync");
    ledger.task("p1", "new", "t1", { status: "working" });
    ledger.detail("p1", "new", entry(1, "y".repeat(3000)));
    ledger.task("p1", "new", "t1", { status: "done" });
    const written = write.mock.calls.reduce((n, [, data]) => n + String(data).length, 0);
    expect(written).toBeLessThan(10_000);
  });

  it("is there after a restart, also when the app was stopped in the middle of a line", () => {
    const ledger = new ChangeLedger(dir);
    ledger.detail("p1", "r1", entry(1));
    ledger.detail("p1", "r1", entry(2));
    fs.appendFileSync(path.join(dir, "p1.details", logs()[0]!), '{"at":"2026');
    const again = new ChangeLedger(dir);
    expect(texts(again, "r1")).toEqual(["answer 1", "answer 2"]);
    again.detail("p1", "r1", entry(3));
    expect(texts(new ChangeLedger(dir), "r1")).toEqual(["answer 1", "answer 2", "answer 3"]);
  });

  it("keeps the newest entries, and its file does not grow without end", () => {
    const ledger = new ChangeLedger(dir);
    for (let i = 0; i < 2 * MAX_DETAILS + 5; i++) ledger.detail("p1", "r1", entry(i));
    expect(texts(ledger, "r1")).toHaveLength(MAX_DETAILS);
    expect(texts(ledger, "r1").at(-1)).toBe(`answer ${2 * MAX_DETAILS + 4}`);
    expect(fs.readFileSync(path.join(dir, "p1.details", logs()[0]!), "utf8").split("\n").length).toBeLessThan(2 * MAX_DETAILS);
  });

  it("moves the logs an earlier version kept in the project's file, and loses nothing", () => {
    fs.writeFileSync(path.join(dir, "p1.json"), JSON.stringify({ version: 1, seq: 0, files: [], runs: { r1: { tasks: { t1: { status: "done" } }, checks: [], finished: "done", details: [entry(1), entry(2)] } } }));
    const ledger = new ChangeLedger(dir);
    expect(ledger.runRecord("p1", "r1")).toMatchObject({ tasks: { t1: { status: "done" } }, finished: "done" });
    expect(texts(ledger, "r1")).toEqual(["answer 1", "answer 2"]);
    expect(main()).not.toContain("answer 1");
    expect(texts(new ChangeLedger(dir), "r1")).toEqual(["answer 1", "answer 2"]);
  });

  it("is never written over when it cannot be read right now", () => {
    new ChangeLedger(dir).detail("p1", "r1", entry(1));
    const again = new ChangeLedger(dir);
    const real = fs.readFileSync;
    const read = vi.spyOn(fs, "readFileSync").mockImplementation(((file: string, ...rest: []) => {
      if (String(file).endsWith(".jsonl")) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return real(file, ...rest);
    }) as never);
    expect(texts(again, "r1")).toEqual([]);
    expect(() => again.detail("p1", "r1", entry(2))).toThrow("busy");
    read.mockRestore();
    again.detail("p1", "r1", entry(3));
    expect(texts(new ChangeLedger(dir), "r1")).toEqual(["answer 1", "answer 3"]);
  });

  it("never stops a delivery from being saved when an old log cannot be removed", () => {
    const ledger = new ChangeLedger(dir);
    for (let run = 0; run < 200; run++) ledger.detail("p1", `r${run}`, entry(run));
    vi.spyOn(fs, "rmSync").mockImplementation(() => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); });
    ledger.deliver("p1", { path: "a.js", runId: "r199", taskId: "t1", agentKey: undefined, agentName: "A", hash: null });
    ledger.task("p1", "new", "t1", { status: "done" });
    vi.restoreAllMocks();
    expect(Object.keys((JSON.parse(main()) as { runs: object }).runs)).toContain("new");
  });

  it("is removed with its run and with its project", () => {
    const ledger = new ChangeLedger(dir);
    for (let run = 0; run < 203; run++) ledger.detail("p1", `r${run}`, entry(run));
    expect(logs()).toHaveLength(200);
    expect(texts(ledger, "r0")).toEqual([]);
    ledger.forget("p1");
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(texts(ledger, "r202")).toEqual([]);
  });

  it("never uses a run id as a path", () => {
    new ChangeLedger(dir).detail("p1", "../../outside", entry(1));
    expect(logs()).toEqual([expect.stringMatching(/^[0-9a-f]{32}\.jsonl$/)]);
  });
});
