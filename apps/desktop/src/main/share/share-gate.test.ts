import { describe, expect, it } from "vitest";
import type { AreaRecord } from "../teams/areas";
import type { SharedTask } from "../teams/shared-tasks";
import { shareGate } from "./share-gate";

const area = { key: "map", folders: ["map/", "world/Kartor åäö/"] } as Pick<AreaRecord, "key" | "folders">;
let n = 0;
const task = (over: Partial<SharedTask>): SharedTask => ({ key: `t${++n}`, title: "Task", paths: ["map/tiles.ts"], dependsOn: [], status: "done", owner: "Eva", ownerId: "me", mine: true, runId: null, expiresAt: null, blockedBy: [], areas: [], verification: "passed", blockers: [], version: 1, updatedAt: `2026-12-20T1${n % 10}:00:00Z`, ...over });

describe("which of my tasks stand in the way of a Share", () => {
  it("finds nothing without tasks, and nothing to warn about when every task here passed", () => {
    expect(shareGate(area, undefined)).toEqual({ unverified: [], keys: [], verified: false });
    const g = shareGate(area, [task({}), task({})]);
    expect(g.unverified).toEqual([]);
    expect(g.verified).toBe(true);
    expect(g.keys).toHaveLength(2);
  });

  it("lists my tasks that are still working, failed, blocked or not checked, newest first, and is not verified", () => {
    const tasks = [
      task({ key: "a", title: "Draw tiles", status: "claimed", verification: "not_run", updatedAt: "2026-12-20T10:00:00Z" }),
      task({ key: "b", title: "Fix scrolling", status: "done", verification: "failed", updatedAt: "2026-12-20T11:00:00Z" }),
      task({ key: "c", title: "Load maps", status: "done", verification: "blocked", updatedAt: "2026-12-20T12:00:00Z" }),
      task({ key: "d", title: "Old", status: "expired", verification: "not_run", updatedAt: "2026-12-20T09:00:00Z" }),
      task({ key: "e", title: "Fine", status: "done", verification: "passed", updatedAt: "2026-12-20T13:00:00Z" }),
    ];
    const g = shareGate(area, tasks);
    expect(g.unverified.map((t) => [t.key, t.state])).toEqual([["c", "blocked"], ["b", "failed"], ["a", "working"], ["d", "not_checked"]]);
    expect(g.verified).toBe(false);
    expect(g.keys).toEqual(["c", "b", "a", "d", "e"]);
  });

  it("ignores other people's tasks, tasks nobody started, and tasks in other areas", () => {
    const g = shareGate(area, [
      task({ mine: false, status: "claimed", verification: "not_run" }),
      task({ status: "open", verification: "not_run" }),
      task({ status: "cancelled", verification: "not_run" }),
      task({ status: "claimed", verification: "not_run", paths: ["engine/loop.ts"] }),
    ]);
    expect(g).toEqual({ unverified: [], keys: [], verified: false });
  });

  it("matches by paths, not by the areas field, and treats backslashes and åäö like forward slashes", () => {
    const labelled = task({ status: "claimed", verification: "not_run", paths: ["docs/a.md"], areas: ["area:map", "capability:x"] });
    expect(shareGate(area, [labelled]).unverified).toEqual([]);
    const windows = task({ key: "w", status: "claimed", verification: "not_run", paths: ["world\\Kartor åäö\\Östra delen.png"] });
    expect(shareGate(area, [windows]).unverified.map((t) => t.key)).toEqual(["w"]);
  });

  it("carries at most five keys, the unverified first, and cuts long titles", () => {
    const many = Array.from({ length: 7 }, (_, i) => task({ key: `k${i}`, title: "x".repeat(200), status: i < 2 ? "claimed" : "done", verification: i < 2 ? "not_run" : "passed" }));
    const g = shareGate(area, many);
    expect(g.keys).toHaveLength(5);
    expect(g.keys.slice(0, 2).sort()).toEqual(["k0", "k1"]);
    expect(g.unverified[0]!.title).toHaveLength(80);
  });
});
