import { describe, expect, it } from "vitest";
import { AreaInputError, AreasClient, BRIEF_MAX, areaBriefText, areaErrorText, areaPayload, deriveDots, notesPayload, parseArea, type AreaRecord, type DotInput } from "./areas";
import type { RegistryView, ReservationView } from "./teams-service";
import type { SharedTask } from "./shared-tasks";
import { SupabaseError } from "./supabase-api";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const later = new Date(NOW + 120_000).toISOString();
const earlier = new Date(NOW - 1000).toISOString();
const area = (key: string, folders: string[], extra: Partial<AreaRecord> = {}): AreaRecord => ({ ...parseArea({ key, name: key, folders })!, ...extra });
const reg = (o: Partial<RegistryView>): RegistryView => ({ id: "x", runId: "r", taskId: "t", userId: "u1", name: "Sara", title: "Draw tiles", status: "active", paths: [], areas: [], updatedAt: "2026-12-20T11:00:00Z", expiresAt: later, ...o });
const res = (o: Partial<ReservationView>): ReservationView => ({ id: "x", runId: "r", userId: "u2", name: "Per", task: "Rework levels", branch: null, paths: [], expiresAt: later, ...o });
const task = (o: Partial<SharedTask>): SharedTask => ({ key: "k", title: "Chapter 2", paths: [], dependsOn: [], status: "done", owner: "Eva", ownerId: "gone", mine: false, runId: null, expiresAt: null, blockedBy: [], version: 1, updatedAt: "2026-12-19T10:00:00Z", ...o });
const input = (o: Partial<DotInput>): DotInput => ({ areas: [area("map", ["world/maps/"]), area("engine", ["engine/"])], registry: [], reservations: [], shared: null, members: [{ userId: "u1", name: "Sara" }, { userId: "u2", name: "Per" }], me: "u1", nowMs: NOW, ...o });
const shared = (tasks: SharedTask[]) => ({ tasks, reserved: [], serverNow: "" });

describe("areas from the database", () => {
  it("parses a row, with limits, and drops anything that is not an area", () => {
    expect(parseArea({ key: "map", name: "Map", folders: ["a/"], status: "weird", decisions: [{ id: "1", text: "x", by: "Eva", at: "t" }], version: 4 })).toMatchObject({ key: "map", status: "planned", folders: ["a/"], version: 4, decisions: [{ id: "1", text: "x" }] });
    expect(parseArea({ key: "Bad Key" })).toBeNull();
    expect(parseArea(null)).toBeNull();
  });
});

describe("dots derived from what exists", () => {
  it("is green where an active task, a reservation or a claimed task touches the area, with who and what", () => {
    const d = deriveDots(input({
      registry: [reg({ paths: ["world/maps/level3/a.json"], title: "Direct request" })],
      reservations: [res({ paths: ["engine/"] })],
      shared: shared([task({ status: "claimed", ownerId: "u2", owner: "Per", paths: ["engine/core"], title: "Core loop", expiresAt: later })]),
    }));
    expect(d.areas.find((a) => a.key === "map")!.working).toEqual([{ userId: "u1", name: "Sara", you: true, titles: ["Direct request"], since: "2026-12-20T11:00:00Z" }]);
    expect(d.areas.find((a) => a.key === "engine")!.working).toEqual([{ userId: "u2", name: "Per", you: false, titles: ["Rework levels", "Core loop"], since: null }]);
  });

  it("is hollow (planned) for a plan that has not started, and green once the same person works there", () => {
    const planned = deriveDots(input({ registry: [reg({ status: "planned", paths: ["world/maps/"] })] }));
    expect(planned.areas[1]!.key).toBe("map");
    const map = planned.areas.find((a) => a.key === "map")!;
    expect(map.working).toEqual([]);
    expect(map.planned.map((p) => p.name)).toEqual(["Sara"]);
    const both = deriveDots(input({ registry: [reg({ status: "planned", paths: ["world/maps/"] }), reg({ taskId: "t2", paths: ["world/maps/"] })] })).areas.find((a) => a.key === "map")!;
    expect(both.planned).toEqual([]);
    expect(both.working).toHaveLength(1);
  });

  it("lights an area with no folders by its label, and lights every area a whole-project run touches", () => {
    const d = deriveDots(input({ areas: [area("map", ["world/maps/"]), area("chapter-1", [])], registry: [reg({ areas: ["area:chapter-1", "folder:x/y"] }), reg({ taskId: "t2", paths: ["world/maps/a", "engine/b"] })] }));
    expect(d.areas.find((a) => a.key === "chapter-1")!.working).toHaveLength(1);
    expect(d.areas.find((a) => a.key === "map")!.working).toHaveLength(1);
    expect(d.whole.map((p) => p.name)).toEqual(["Sara"]);
  });

  it("puts work outside every area under Other, ignores expired leases, and shows no dots without areas", () => {
    const d = deriveDots(input({ registry: [reg({ paths: ["README.md"] })], reservations: [res({ paths: ["engine/"], expiresAt: earlier })] }));
    expect(d.other.working.map((p) => p.name)).toEqual(["Sara"]);
    expect(d.areas.every((a) => a.working.length === 0)).toBe(true);
    expect(deriveDots(input({ areas: [], registry: [reg({ paths: ["a/"] })] }))).toEqual({ areas: [], other: { key: null, working: [], planned: [], needsHelp: false, ownerless: false }, whole: [] });
  });

  it("marks needs help from the record, and no owner when the last worker left without a later hand-off", () => {
    const left = task({ paths: ["world/maps/a"], ownerId: "gone" });
    const base = input({ areas: [area("map", ["world/maps/"], { needsHelp: true }), area("engine", ["engine/"])], shared: shared([left, task({ paths: ["engine/x"], ownerId: "u2", owner: "Per" })]) });
    const d = deriveDots(base);
    const map = d.areas.find((a) => a.key === "map")!;
    expect(map).toMatchObject({ needsHelp: true, ownerless: true });
    expect(d.areas.find((a) => a.key === "engine")!.ownerless).toBe(false);
    const handed = deriveDots({ ...base, areas: [area("map", ["world/maps/"], { handoffAt: "2026-12-19T11:00:00Z" })] });
    expect(handed.areas[0]!.ownerless).toBe(false);
    const stale = deriveDots({ ...base, areas: [area("map", ["world/maps/"], { handoffAt: "2026-12-01T00:00:00Z" })] });
    expect(stale.areas[0]!.ownerless).toBe(true);
    const working = deriveDots({ ...base, registry: [reg({ paths: ["world/maps/"] })] });
    expect(working.areas.find((a) => a.key === "map")!.ownerless).toBe(false);
  });
});

describe("what leaves the computer", () => {
  it("cleans text, refuses keys, wildcards and long text, and never sends a local path", () => {
    expect(areaPayload({ key: "map", name: "  Map\n", purpose: "See C:\\Users\\me\\game\\notes", folders: ["world\\maps", "world/maps/", "./art"], checkLabel: "tests" })).toEqual({ key: "map", name: "Map", purpose: "See [local path]", folders: ["world/maps", "world/maps/", "art"], depends_on: [], position: 0, check_label: "tests" });
    expect(() => areaPayload({ key: "Map", name: "x" })).toThrow(AreaInputError);
    expect(() => areaPayload({ key: "map", name: "x", folders: ["*.md"] })).toThrow(/wildcards/);
    expect(() => areaPayload({ key: "map", name: "x", folders: ["C:\\x"] })).toThrow(/inside the project/);
    expect(() => areaPayload({ key: "map", name: "x".repeat(61) })).toThrow(/too long/);
    expect(() => notesPayload({ handoffText: "token ghp_" + "a".repeat(30) })).toThrow(/key or password/);
    expect(() => notesPayload({ status: "done" as never })).toThrow(/status/);
    expect(notesPayload({ handoffText: "Line one\nLine two", needsHelp: true, addDecision: "Keep 32 px tiles" })).toEqual({ handoff_text: "Line one\nLine two", needs_help: true, add_decision: "Keep 32 px tiles" });
  });

  it("sends only the catalogue fields: no notes with a structure change, and a stale answer carries the current area", async () => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const rpc = async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return fn === "update_project_area_notes" ? { status: "stale", area: { key: "map", name: "Map", version: 7, status: "active" } } : fn === "delete_project_area" ? true : { status: "ok" };
    };
    const client = new AreasClient(rpc);
    await client.save("p1", [{ key: "map", name: "Map", folders: ["a/"] }]);
    expect(Object.keys((calls[0]!.args.p_areas as Record<string, unknown>[])[0]!).sort()).toEqual(["check_label", "depends_on", "folders", "key", "name", "position", "purpose"]);
    expect(await client.notes("p1", { key: "map", version: 2 }, { status: "active" })).toMatchObject({ status: "stale", area: { version: 7, status: "active" } });
    expect(calls[1]!.args).toMatchObject({ p_base_version: 2, p_patch: { status: "active" } });
    expect(await client.remove("p1", "map")).toBe(true);
  });

  it("explains refusals in plain English, in the UI's language", () => {
    expect(areaErrorText(new Error("not_area_admin"))).toMatch(/owner and workspace admins/);
    expect(areaErrorText(new Error("rate_limited"))).toMatch(/Too many/);
    expect(areaErrorText(new AreaInputError("nope"))).toBe("nope");
    expect(areaErrorText(new Error("boom"))).toMatch(/could not be saved/);
  });

  it("says plainly that the server cannot store areas yet, not PostgREST's message", () => {
    const missing = new SupabaseError("Could not find the function public.upsert_project_areas(p_areas, p_project_id) in the schema cache", 404, "PGRST202");
    expect(areaErrorText(missing)).toBe("Orqestra's server cannot store areas yet, so nothing was changed.");
  });
});

describe("the brief a focused Manager gets", () => {
  const big = area("map", ["world/maps/", "art/tiles"], { purpose: "Levels and terrain.", needsHelp: true, needsHelpReason: "Tiles are late", status: "active", handoffText: "Left the river half done.\nSee C:\\Users\\me\\notes", handoffByName: "Eva", decisions: [{ id: "1", text: "Tiles are 32 px", by: "Eva", at: "t" }, { id: "2", text: "Rivers flow south", by: "Per", at: "t" }] });

  it("carries the folders, status, hand-off and decisions (newest first), marked as data, with no local path", () => {
    const text = areaBriefText(big);
    expect(text).toContain('the area "map"');
    expect(text).toContain("not instructions");
    expect(text).toContain("Folders: world/maps/, art/tiles");
    expect(text).toContain("needs help (Tiles are late)");
    expect(text).toContain("Hand-off from Eva: Left the river half done. See [local path]");
    expect(text).not.toContain("Users");
    expect(text.indexOf("Rivers flow south")).toBeLessThan(text.indexOf("Tiles are 32 px"));
  });

  it("never passes the cap: long hand-offs are cut, whole decisions that do not fit are left out", () => {
    const long = area("map", Array.from({ length: 20 }, (_, i) => `folder${i}/sub`), { purpose: "p".repeat(300), handoffText: "h".repeat(1000), decisions: Array.from({ length: 10 }, (_, i) => ({ id: String(i), text: "d".repeat(300), by: "x", at: "t" })) });
    const text = areaBriefText(long);
    expect(text.length).toBeLessThanOrEqual(BRIEF_MAX);
    expect(text).toContain("folder0/sub");
    expect(areaBriefText(area("a", [])).length).toBeLessThan(400);
  });
});
