import { describe, expect, it } from "vitest";
import type { Product } from "../preview/products";
import { artifactKey, artifactOf, entryIsRelative, hostingProjectFor, mergeShared, parseArtifact, SharedArtifacts, type ArtifactBackend, type SharedArtifact } from "./artifacts";

const S = "30000000-0000-4000-8000-000000000002";
const OWNER = "00000000-0000-4000-8000-0000000000aa";
// A product, with any field changed; a field given as undefined is left out, as findProducts leaves it out.
const prod = (o: { [K in keyof Product]?: Product[K] | undefined } = {}): Product =>
  Object.fromEntries(Object.entries({ id: "p1", folder: "games/padel", entry: "games/padel/package.json", name: "Padel", kind: "app", files: ["a"], updatedAt: 5, appKind: "web", ...o }).filter(([, v]) => v !== undefined)) as unknown as Product;
const row = (o: Record<string, unknown> = {}) => ({ id: "10000000-0000-4000-8000-000000000001", artifact_key: artifactKey("games/padel", "games/padel/package.json"), kind: "app", name: "Padel", icon: "globe", entry: "games/padel/package.json", app_kind: "web", hosting_project: null, hosting_owner: null, version: 1, deleted_at: null, ...o });

describe("a node is the same on every computer", () => {
  it("gets its key from the app's own folder and entry, so two members' scans agree and different apps differ", () => {
    expect(artifactKey("games/padel", "games/padel/index.html")).toBe(artifactKey("games/padel", "games/padel/index.html"));
    expect(artifactKey("games/padel", "games/padel/index.html")).toMatch(/^[0-9a-f]{16}$/);
    expect(artifactKey("a", "a/x")).not.toBe(artifactKey("b", "b/x"));
    expect(artifactKey("ab", "c")).not.toBe(artifactKey("a", "bc"));
    expect(hostingProjectFor(S, "0123456789abcdef")).toBe(`${S}-0123456789abcdef`);
    expect(hostingProjectFor(S, "0123456789abcdef").length).toBeLessThanOrEqual(64);
  });

  it("never lets a path from someone's computer into a node, or a node that is not an app, a page or a document", () => {
    for (const entry of ["/home/edwin/p/index.html", "C:\\Users\\e\\p\\index.html", "../x", "a/../b", "./x", "a\\b", "", "x".repeat(301)]) expect(entryIsRelative(entry), entry).toBe(false);
    expect(entryIsRelative("my games/padel v2.1/index.html")).toBe(true);
    expect(artifactOf(prod({ entry: "/abs/index.html" }))).toBeNull();
    expect(artifactOf(prod({ folder: "../up" }))).toBeNull();
    expect(artifactOf(prod({ name: "   " }))).toBeNull();
    expect(artifactOf(prod({ kind: "exe" as never }))).toBeNull();
    expect(artifactOf(prod({ folder: "" }))).toMatchObject({ entry: "games/padel/package.json" });
    expect(artifactOf(prod())).toMatchObject({ kind: "app", name: "Padel", icon: "globe", appKind: "web" });
    expect(artifactOf(prod({ appKind: "mobile-web" }))!.icon).toBe("phone");
    expect(artifactOf(prod({ kind: "document", appKind: undefined, entry: "r.md", folder: "" }))).toMatchObject({ icon: "folder", appKind: null });
    expect(artifactOf(prod({ name: "n".repeat(200) }))!.name).toHaveLength(80);
  });

  it("checks a row from the database before it shows it", () => {
    expect(parseArtifact(row())).toMatchObject({ key: artifactKey("games/padel", "games/padel/package.json"), name: "Padel", deleted: false, hosting: null });
    expect(parseArtifact(row({ hosting_project: `${S}-0123456789abcdef`, hosting_owner: OWNER }))!.hosting).toEqual({ project: `${S}-0123456789abcdef`, owner: OWNER });
    expect(parseArtifact(row({ hosting_project: "x", hosting_owner: null }))!.hosting).toBeNull();
    expect(parseArtifact(row({ deleted_at: "2026-12-22T00:00:00Z" }))!.deleted).toBe(true);
    expect(parseArtifact(row({ icon: "Not An Icon" }))!.icon).toBeNull();
    for (const bad of [null, "x", row({ id: "no" }), row({ artifact_key: "zz" }), row({ kind: "exe" }), row({ name: "" }), row({ entry: "/etc/passwd" }), row({ entry: "../x" })]) expect(parseArtifact(bad)).toBeNull();
  });
});

describe("one list for everyone", () => {
  const remote = (o: Record<string, unknown> = {}): SharedArtifact => parseArtifact(row(o))!;

  it("makes one node of a shared node and a local product with the same key, and keeps the files that are here", () => {
    const out = mergeShared(S, [prod()], [remote()]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "p1", files: ["a"], shared: { sharedProjectId: S, remoteOnly: false, artifactId: "10000000-0000-4000-8000-000000000001" } });
  });

  it("shows a node that has no files here, from what is shared, so it can be opened when its maker is offline", () => {
    const out = mergeShared(S, [], [remote({ hosting_project: `${S}-0123456789abcdef`, hosting_owner: OWNER })]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: `artifact:${artifactKey("games/padel", "games/padel/package.json")}`, name: "Padel", kind: "app", files: [], appKind: "web", shared: { remoteOnly: true, hosting: { owner: OWNER } } });
  });

  it("hides a removed node, also where this computer still has its files, and never shows it twice", () => {
    expect(mergeShared(S, [prod()], [remote({ deleted_at: "2026-12-22T00:00:00Z" })])).toEqual([]);
    expect(mergeShared(S, [prod(), prod({ id: "p2" })], [remote()])).toHaveLength(1);
    expect(mergeShared(S, [], [remote(), remote({ id: "10000000-0000-4000-8000-000000000002" })])).toHaveLength(1);
  });

  it("shows a product that is not shared yet as it is, and passes through one that cannot be shared", () => {
    expect(mergeShared(S, [prod()], [])).toEqual([prod()]);
    const odd = prod({ id: "odd", entry: "/abs/x.html" });
    expect(mergeShared(S, [odd], [])).toEqual([odd]);
  });
});

function backend(rows: unknown[] = [], over: { failUpsert?: boolean; failSelect?: boolean } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  let selects = 0;
  const b: ArtifactBackend = {
    rpc(fn, args) {
      calls.push({ fn, args });
      if (over.failUpsert) return Promise.reject(new Error("You can view this project but not change it."));
      if (fn === "artifact_upsert") rows.push(row({ artifact_key: args.p_key, name: args.p_name, entry: args.p_entry, kind: args.p_kind, icon: args.p_icon, app_kind: args.p_app_kind }));
      return Promise.resolve(fn === "artifact_remove");
    },
    select() {
      selects++;
      return over.failSelect ? Promise.reject(new Error("offline")) : Promise.resolve([...rows]);
    },
  };
  return { b, calls, rows, selects: () => selects };
}

describe("the shared list on this computer", () => {
  it("adds only what is missing, once, never renames a node that exists, and never sends a path from this computer", async () => {
    const { b, calls } = backend([row()]);
    const art = new SharedArtifacts(b);
    const out = await art.products(S, [prod(), prod({ id: "p2", folder: "tools/x", entry: "tools/x/index.html", name: "X", kind: "web", appKind: undefined })]);
    expect(out).toHaveLength(2);
    expect(calls.map((c) => [c.fn, c.args.p_entry, c.args.p_mode])).toEqual([["artifact_upsert", "tools/x/index.html", "create"]]);
    expect(JSON.stringify(calls)).not.toMatch(/\/home|C:\\|workspace/i);
    // Asked again: nothing more to add.
    calls.length = 0;
    await art.products(S, [prod(), prod({ id: "p2", folder: "tools/x", entry: "tools/x/index.html", name: "X", kind: "web", appKind: undefined })]);
    expect(calls).toEqual([]);
  });

  it("does not bring a removed node back, but a member who asks for it does", async () => {
    const { b, calls } = backend([row({ deleted_at: "2026-12-22T00:00:00Z" })]);
    const art = new SharedArtifacts(b);
    expect(await art.products(S, [prod()])).toEqual([]);
    expect(calls).toEqual([]);
    await art.save(S, prod(), "revive");
    expect(calls[0]).toMatchObject({ fn: "artifact_upsert", args: { p_mode: "revive", p_name: "Padel" } });
  });

  it("keeps working for a viewer and when the database cannot be reached", async () => {
    const viewer = backend([], { failUpsert: true });
    expect(await new SharedArtifacts(viewer.b).products(S, [prod()])).toEqual([prod()]);
    const offline = backend([], { failSelect: true });
    expect(await new SharedArtifacts(offline.b).products(S, [prod()])).toEqual([prod()]);
  });

  it("asks the database at most once in a few seconds, and again after that or when told something changed", async () => {
    let t = 0;
    const { b, selects } = backend([row()]);
    const art = new SharedArtifacts(b, () => t, 5_000);
    await art.list(S);
    await art.list(S);
    expect(selects()).toBe(1);
    t = 6_000;
    await art.list(S);
    expect(selects()).toBe(2);
    art.forget(S);
    await art.list(S);
    expect(selects()).toBe(3);
  });

  it("removes and links only what belongs to this project", async () => {
    const { b, calls } = backend([row()]);
    const art = new SharedArtifacts(b);
    const key = artifactKey("games/padel", "games/padel/package.json");
    expect(await art.remove(S, key)).toBe(true);
    await art.link(S, key, hostingProjectFor(S, key));
    await art.link(S, key, null);
    expect(calls.map((c) => c.fn)).toEqual(["artifact_remove", "artifact_set_hosting", "artifact_set_hosting"]);
    await expect(art.remove(S, "../x")).rejects.toThrow(/not a node/);
    await expect(art.link(S, key, "another-hosting")).rejects.toThrow(/does not belong/);
    await expect(art.link(S, key, hostingProjectFor("30000000-0000-4000-8000-000000000009", key))).rejects.toThrow(/does not belong/);
    await expect(art.list("not-a-project")).rejects.toThrow(/not a shared project/);
    await expect(art.save(S, prod({ entry: "/abs" }), "update")).rejects.toThrow(/cannot be shared/);
  });
});
