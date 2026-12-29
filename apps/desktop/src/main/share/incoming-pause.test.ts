import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IncomingPauseStore, holdBack, incomingView, needsReminder, REMIND_AFTER_MS } from "./incoming-pause";
import type { ShareEntry } from "./share-entries";

const share = (id: string, over: Partial<ShareEntry> = {}): ShareEntry => ({ id, areaKey: "map", userId: "sara", name: "Sara", note: "", files: ["map/a.ts"], removed: 0, held: 0, unnamed: 0, transport: "cloud", ref: null, commit: null, verified: false, taskKeys: [], at: "2026-12-20T13:00:00Z", ...over });
const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "orq-pause-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe("what a pause holds back", () => {
  it("holds back nothing without a pause", () => {
    const all = [share("1"), share("2")];
    expect(holdBack(all, null, "me")).toEqual({ visible: all, waiting: [] });
    expect(incomingView(null, [])).toMatchObject({ paused: false, waiting: 0 });
  });

  it("keeps what was shown, holds back new Shares from teammates, and always shows your own", () => {
    const old = share("old");
    const theirs = share("new1", { areaKey: "docs", files: ["docs\\Kapitel åäö\\Ny fil.md", "docs/b.md"] });
    const mine = share("mine", { userId: "me", name: "Me" });
    const r = holdBack([theirs, mine, old], { since: "2026-12-20T13:40:00Z", known: ["old"] }, "me");
    expect(r.visible.map((s) => s.id)).toEqual(["mine", "old"]);
    expect(r.waiting.map((s) => s.id)).toEqual(["new1"]);
    // Paths with backslashes (a Windows computer) are counted once each and passed on as they came; the window shows them with "/".
    const v = incomingView({ since: "2026-12-20T13:40:00Z", known: ["old"] }, r.waiting);
    expect(v).toEqual({ paused: true, since: "2026-12-20T13:40:00Z", waiting: 1, areas: ["docs"], files: ["docs\\Kapitel åäö\\Ny fil.md", "docs/b.md"] });
  });

  it("reminds after two hours and never before", () => {
    const since = "2026-12-20T13:40:00Z";
    const t = Date.parse(since);
    expect(needsReminder(since, t + REMIND_AFTER_MS - 1)).toBe(false);
    expect(needsReminder(since, t + REMIND_AFTER_MS)).toBe(true);
    expect(needsReminder(null, t)).toBe(false);
  });
});

describe("the pause store", () => {
  it("keeps a pause across a restart and ends it only when asked", () => {
    const file = path.join(tmp(), "state", "incoming-pause.json");
    const a = new IncomingPauseStore(file, () => Date.parse("2026-12-20T13:40:00Z"));
    a.pause("p1", ["s1", "s2"]);
    a.pause("p1", ["s1", "s2", "s3"]); // a second pause keeps the first
    expect(new IncomingPauseStore(file).get("p1")).toEqual({ since: "2026-12-20T13:40:00.000Z", known: ["s1", "s2"] });
    expect(new IncomingPauseStore(file).isPaused("p2")).toBe(false);
    a.resume("p1");
    expect(new IncomingPauseStore(file).isPaused("p1")).toBe(false);
  });

  it("starts unpaused when the file is damaged, and works with a Windows-style folder name", () => {
    const dir = tmp();
    const bad = path.join(dir, "bad.json");
    fs.writeFileSync(bad, "{not json");
    expect(new IncomingPauseStore(bad).isPaused("p1")).toBe(false);
    // Backslashes are an ordinary character in a file name on Linux and a separator on Windows; neither may break the store.
    const odd = path.join(dir, "Mina dokument åäö", "incoming-pause.json");
    const s = new IncomingPauseStore(odd);
    s.pause("p1", ["x"]);
    expect(new IncomingPauseStore(odd).isPaused("p1")).toBe(true);
    expect(path.win32.basename("C:\\Users\\Edwin\\AppData\\orqestra\\incoming-pause.json")).toBe("incoming-pause.json");
  });

  it("a file that cannot be read right now counts as paused, is never written over, and is read as soon as it can be", () => {
    const file = path.join(tmp(), "incoming-pause.json");
    new IncomingPauseStore(file, () => Date.parse("2026-12-20T13:40:00Z")).pause("p1", ["s1"]);
    const before = fs.readFileSync(file, "utf8");
    const real = fs.readFileSync;
    const held = vi.spyOn(fs, "readFileSync").mockImplementation(((f: string, ...rest: []) => {
      if (f === file) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return real(f, ...rest);
    }) as never);
    const s = new IncomingPauseStore(file, () => Date.parse("2026-12-20T15:00:00Z"));
    try {
      expect(s.isPaused("p1")).toBe(true);
      expect(s.get("p1")).toEqual({ since: "2026-12-20T15:00:00.000Z", known: [] });
      expect(() => s.pause("p2", [])).toThrow(/could not be read right now/);
      expect(() => s.resume("p1")).toThrow(/could not be read right now/);
    } finally { held.mockRestore(); }
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(s.get("p1")).toEqual({ since: "2026-12-20T13:40:00.000Z", known: ["s1"] });
    expect(s.isPaused("p2")).toBe(false);
    s.pause("p2", []);
    expect(new IncomingPauseStore(file).isPaused("p1")).toBe(true);
  });

  it("keeps a damaged file aside when a new pause is saved", () => {
    const dir = tmp();
    const file = path.join(dir, "incoming-pause.json");
    for (const text of ["{not json", "null"]) {
      fs.writeFileSync(file, text);
      const s = new IncomingPauseStore(file);
      expect(s.isPaused("p1")).toBe(false);
      s.pause("p1", []);
      expect(new IncomingPauseStore(file).isPaused("p1")).toBe(true);
    }
    expect(fs.readdirSync(dir).filter((f) => f.includes(".unreadable-")).map((f) => fs.readFileSync(path.join(dir, f), "utf8"))).toEqual(["{not json"]);
  });
});
