import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LiveOutbox } from "../live/live-outbox";
import { CloudTransport, type CloudShareDeps, type UploadResult } from "./cloud-transport";
import { ShareService, type Announce, type Announcement } from "./share-service";
import { SHARE_LIMITS, type ShareTransport } from "./transport";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "share-")); dirs.push(d); return d; };
const put = (root: string, rel: string, text: string | Buffer = "x") => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
const has = (root: string, rel: string) => fs.existsSync(path.join(root, rel));

function setup(extra: Partial<CloudShareDeps> = {}) {
  const work = tmp();
  const mirror = tmp();
  const state = path.join(tmp(), "outbox.json");
  const uploads: UploadResult[] = [];
  const deps: CloudShareDeps = {
    workDir: work, mirrorFiles: mirror, stateFile: state, unavailable: null, freeBytes: null,
    upload: async () => { const r: UploadResult = { uploaded: fs.readdirSync(mirror, { recursive: true }).map((f) => String(f).replace(/\\/g, "/")).filter((f) => fs.statSync(path.join(mirror, f)).isFile()), conflicts: [], full: null }; uploads.push(r); return r; },
    ...extra,
  };
  return { work, mirror, state, uploads, t: new CloudTransport(deps), deps };
}

describe("the bridge, run for part of the folder", () => {
  it("looks only at the paths asked for, and a dry run writes nothing", () => {
    const work = tmp(); const mirror = tmp(); const state = path.join(tmp(), "s.json");
    put(work, "characters/hero.txt"); put(work, "map/level1.txt");
    const bridge = new LiveOutbox({ workDir: work, mirrorFiles: mirror, stateFile: state });
    const dry = bridge.copyOnce({ include: (r) => r.startsWith("characters/"), dry: true });
    expect(dry.copied).toEqual(["characters/hero.txt"]);
    expect(has(mirror, "characters/hero.txt")).toBe(false);
    expect(fs.existsSync(state)).toBe(false);
    const real = bridge.copyOnce({ include: (r) => r.startsWith("characters/") });
    expect(real.copied).toEqual(["characters/hero.txt"]);
    expect(has(mirror, "map/level1.txt")).toBe(false);
  });

  it("removes only what it copied itself, only inside the paths, and reports a file that is too large instead of skipping it", () => {
    const work = tmp(); const mirror = tmp(); const state = path.join(tmp(), "s.json");
    put(work, "a/one.txt"); put(work, "b/two.txt");
    const bridge = new LiveOutbox({ workDir: work, mirrorFiles: mirror, stateFile: state });
    bridge.copyOnce();
    fs.rmSync(path.join(work, "a/one.txt")); fs.rmSync(path.join(work, "b/two.txt"));
    const r = bridge.copyOnce({ include: (p) => p.startsWith("a/") });
    expect(r.removed).toEqual(["a/one.txt"]);
    expect(has(mirror, "b/two.txt")).toBe(true);
    fs.closeSync(fs.openSync(path.join(work, "a/huge.bin"), "w")); fs.truncateSync(path.join(work, "a/huge.bin"), 26 * 1024 * 1024);
    const big = bridge.copyOnce({ include: (p) => p.startsWith("a/"), dry: true });
    expect(big.tooLarge).toEqual([{ path: "a/huge.bin", size: 26 * 1024 * 1024 }]);
    expect(big.copied).toEqual([]);
  });
});

describe("Share through the Cloud transport", () => {
  it("shares only the area's changed files, skips what did not change, and says which are confirmed", async () => {
    const s = setup();
    put(s.work, "characters/hero.txt", "hat"); put(s.work, "characters/sprites/a.png", "png"); put(s.work, "map/level1.txt", "map");
    const plan = s.t.plan(["characters/"]);
    expect(plan.toSend.map((f) => f.path).sort()).toEqual(["characters/hero.txt", "characters/sprites/a.png"]);
    expect(has(s.mirror, "characters/hero.txt")).toBe(false);
    const out = await s.t.send(plan);
    expect(out.sent.sort()).toEqual(["characters/hero.txt", "characters/sprites/a.png"]);
    expect(out.pending).toBe(false);
    expect(has(s.mirror, "map/level1.txt")).toBe(false);
    const again = s.t.plan(["characters/"]);
    expect(again.toSend).toEqual([]);
    expect(again.unchanged).toBe(2);
    expect((await s.t.send(again)).sent).toEqual([]);
    expect(s.uploads).toHaveLength(1);
  });

  it("never shares a secret: .env, keys, secret-looking names and key contents stay out of the live copy, and are listed as held back", async () => {
    const s = setup();
    put(s.work, "characters/hero.txt", "hat");
    put(s.work, "characters/.env", "TOKEN=abc123456789");
    put(s.work, "characters/id_rsa", "-----BEGIN OPENSSH PRIVATE KEY-----\nabc");
    put(s.work, "characters/credentials.json", "{}");
    put(s.work, "characters/notes-secret.json", "hello");
    put(s.work, "characters/readme.txt", "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----");
    put(s.work, "characters/.git/config", "[core]");
    put(s.work, "characters/node_modules/x/index.js", "x");
    const plan = s.t.plan(["characters/"]);
    expect(plan.toSend.map((f) => f.path)).toEqual(["characters/hero.txt"]);
    expect(plan.withheld.map((w) => w.path).sort()).toEqual(["characters/.env", "characters/credentials.json", "characters/id_rsa", "characters/notes-secret.json", "characters/readme.txt"]);
    const out = await s.t.send(plan);
    expect(out.sent).toEqual(["characters/hero.txt"]);
    for (const f of [".env", "id_rsa", "credentials.json", "notes-secret.json", "readme.txt", ".git/config", "node_modules/x/index.js"]) expect(has(s.mirror, `characters/${f}`), f).toBe(false);
    expect(out.withheld.length).toBe(5);
  });

  it("refuses the whole Share before anything is copied when it is too big, too many or does not fit; a too large file is listed and never shared", async () => {
    const many = setup();
    for (let i = 0; i <= SHARE_LIMITS.maxFiles; i++) put(many.work, `a/f${i}.txt`);
    const p1 = many.t.plan(["a/"]);
    expect(p1.blocked).toMatch(/Too many files/);
    const out = await many.t.send(p1);
    expect(out.failed).toMatchObject({ kind: "blocked" });
    expect(fs.readdirSync(many.mirror)).toEqual([]);
    const full = setup({ freeBytes: 3 });
    put(full.work, "a/f.txt", "12345678");
    expect(full.t.plan(["a/"]).blocked).toMatch(/storage is full/);
    const big = setup();
    put(big.work, "a/small.txt"); fs.closeSync(fs.openSync(path.join(big.work, "a/huge.bin"), "w")); fs.truncateSync(path.join(big.work, "a/huge.bin"), 30 * 1024 * 1024);
    const p3 = big.t.plan(["a/"]);
    expect(p3.tooLarge.map((f) => f.path)).toEqual(["a/huge.bin"]);
    expect(p3.blocked).toBeNull();
    const o3 = await big.t.send(p3);
    expect(o3.sent).toEqual(["a/small.txt"]);
    expect(o3.tooLarge).toHaveLength(1);
    expect(has(big.mirror, "a/huge.bin")).toBe(false);
  });

  it("leaves a file someone else changed in the live copy alone and reports it, never overwriting", async () => {
    const s = setup();
    put(s.work, "a/doc.txt", "mine v1");
    await s.t.send(s.t.plan(["a/"]));
    put(s.mirror, "a/doc.txt", "theirs");
    put(s.work, "a/doc.txt", "mine v2");
    const plan = s.t.plan(["a/"]);
    expect(plan.clashes).toEqual(["a/doc.txt"]);
    const out = await s.t.send(plan);
    expect(out.clashes).toContain("a/doc.txt");
    expect(fs.readFileSync(path.join(s.mirror, "a/doc.txt"), "utf8")).toBe("theirs");
  });

  it("keeps the copy and says so when the upload fails (lost connection), and reports a file the engine did not upload as pending", async () => {
    const offline = setup({ upload: async () => { throw new Error("network down"); } });
    put(offline.work, "a/x.txt");
    const out = await offline.t.send(offline.t.plan(["a/"]));
    expect(out).toMatchObject({ sent: [], pending: true, failed: { kind: "offline" } });
    expect(out.failed!.message).toMatch(/uploads when you are back online/);
    expect(has(offline.mirror, "a/x.txt")).toBe(true);
    const partial = setup({ upload: async () => ({ uploaded: ["a/1.txt"], conflicts: [{ path: "a/2.txt", reason: "both changed" }], full: null }) });
    put(partial.work, "a/1.txt"); put(partial.work, "a/2.txt");
    const o2 = await partial.t.send(partial.t.plan(["a/"]));
    expect(o2.sent).toEqual(["a/1.txt"]);
    expect(o2.pending).toBe(true);
    expect(o2.clashes).toContain("a/2.txt");
  });

  it("does not say that files were removed for the others while that waits for a confirmation", async () => {
    const s = setup();
    put(s.work, "a/1.txt"); put(s.work, "a/2.txt");
    await s.t.send(s.t.plan(["a/"]));
    fs.rmSync(path.join(s.work, "a"), { recursive: true });
    const t = new CloudTransport({ ...s.deps, upload: async () => ({ uploaded: [], conflicts: [], full: null, waitingRemovals: ["a/1.txt", "a/2.txt"] }) });
    expect(await t.send(t.plan(["a/"]))).toMatchObject({ removed: [], waitingRemovals: 2, pending: false });
  });

  it("reads Windows-style paths as the same files: a folder with backslashes, and an engine report with backslashes", async () => {
    // The engine reports forward slashes; this fake reports what a Windows directory listing looks like, so the check does not depend on the system running it.
    const s = setup({ upload: async () => ({ uploaded: ["characters\\hero.txt", "characters\\sprites\\a.png"], conflicts: [{ path: "characters\\clash.txt", reason: "both changed" }], full: null }) });
    put(s.work, "characters/hero.txt"); put(s.work, "characters/sprites/a.png"); put(s.work, "map/level1.txt");
    const plan = s.t.plan(["characters\\"]);
    expect(plan.paths).toEqual(["characters/"]);
    expect(plan.toSend.map((f) => f.path).sort()).toEqual(["characters/hero.txt", "characters/sprites/a.png"]);
    const out = await s.t.send(plan);
    expect(out.sent.sort()).toEqual(["characters/hero.txt", "characters/sprites/a.png"]);
    expect(out.pending).toBe(false);
    expect(out.clashes).toEqual(["characters/clash.txt"]);
  });

  it("is unavailable, with one line of why, when Cloud is not ready, the person only views, or the project has no folder here", () => {
    const off = setup({ unavailable: "Share needs the project's files in Orqestra Cloud." });
    expect(off.t.available()).toEqual({ ok: false, reason: "Share needs the project's files in Orqestra Cloud." });
    expect(() => off.t.plan(["a/"])).toThrow(/Cloud/);
    expect(setup({ workDir: null }).t.available()).toMatchObject({ ok: false, reason: expect.stringMatching(/no folder on this computer/) });
    expect(() => setup().t.plan([])).toThrow(/no folders yet/);
  });
});

describe("the Share action", () => {
  it("sends only a plan it made itself, once, and not after it has expired", async () => {
    let now = 1_000;
    const svc = new ShareService(() => now);
    const s = setup();
    put(s.work, "a/x.txt");
    const { id, plan, receives } = await svc.prepare(s.t, ["a/"], { areaKey: "characters", announce: async () => undefined });
    expect(receives).toBe("auto");
    expect(plan.toSend).toHaveLength(1);
    await expect(svc.send("made-up")).rejects.toThrow(/again/);
    expect((await svc.send(id)).sent).toEqual(["a/x.txt"]);
    await expect(svc.send(id)).rejects.toThrow(/again/);
    const second = await svc.prepare(s.t, ["a/"], { areaKey: "characters", announce: async () => undefined });
    now += 11 * 60_000;
    await expect(svc.send(second.id)).rejects.toThrow(/again/);
  });
});

describe("the announcement", () => {
  const announcing = (extra: Partial<CloudShareDeps> = {}) => {
    const s = setup(extra);
    const told: Announcement[] = [];
    const svc = new ShareService();
    const send = async (note: unknown, announce: Announce = async (a) => { told.push(a); }) => svc.send((await svc.prepare(s.t, ["a/"], { areaKey: "characters", announce })).id, note);
    return { s, told, send };
  };

  it("tells the team after the files are confirmed: area, cleaned note, only the files that arrived, counts, and nothing else", async () => {
    const { s, told, send } = announcing();
    put(s.work, "a/hat.png"); put(s.work, "a/.env", "TOKEN=abc123456789");
    const out = await send("  added hat,\n needs the sprite sheet  ");
    expect(out).toMatchObject({ sent: ["a/hat.png"], announced: true });
    expect(told).toEqual([{ areaKey: "characters", note: "added hat, needs the sprite sheet", files: ["a/hat.png"], removed: 0, held: 1, unnamed: 0, transport: "cloud", verified: false, taskKeys: [] }]);
    expect(JSON.stringify(told)).not.toMatch(/\.env|TOKEN/);
  });

  it("names only relative project paths (spaces are fine): an absolute, local, too long or unsafe path is counted as unnamed, never listed", async () => {
    const long = `${"a".repeat(150)}/${"b".repeat(150)}.txt`;
    const sent = ["ok/hat.png", "C:\\Users\\me\\x.png", "/home/me/y.png", "..\\z.png", "~/q.png", "Sprite Sheet.png", "Chapter 1/Intro (draft).docx", "a:b.png", long];
    const fake: ShareTransport = { kind: "cloud", receives: "auto", available: () => ({ ok: true }), plan: () => ({ paths: ["ok/"], toSend: [], toRemove: [], unchanged: 0, withheld: [], tooLarge: [], clashes: [], bytes: 0, blocked: null }),
      send: async () => ({ sent, removed: [], unchanged: 0, withheld: [], tooLarge: [], clashes: [], pending: false }) };
    const told: Announcement[] = [];
    const svc = new ShareService();
    const out = await svc.send((await svc.prepare(fake, ["ok/"], { areaKey: "characters", announce: async (a) => { told.push(a); } })).id, "");
    expect(out.announced).toBe(true);
    expect(told[0]!.files).toEqual(["ok/hat.png", "Sprite Sheet.png", "Chapter 1/Intro (draft).docx"]);
    expect(told[0]!.unnamed).toBe(6);
    expect(told[0]!.files.every((f) => f.length <= SHARE_LIMITS.maxPath && !/^([A-Za-z]:|\/|~|\.\.)|\\/.test(f))).toBe(true);
    expect(JSON.stringify(told)).not.toMatch(/Users|home|\.\./);
  });

  it("allows a Share without a note, and tells nobody when nothing arrived or the upload failed", async () => {
    const quiet = announcing();
    put(quiet.s.work, "a/x.txt");
    expect((await quiet.send(undefined)).announced).toBe(true);
    expect((await quiet.send("")).announced).toBeUndefined();
    expect(quiet.told).toHaveLength(1);
    const offline = announcing({ upload: async () => { throw new Error("down"); } });
    put(offline.s.work, "a/y.txt");
    expect((await offline.send("hello")).failed?.kind).toBe("offline");
    expect(offline.told).toEqual([]);
  });

  it("stops a note that looks like a key or is too long before anything is copied", async () => {
    const { s, told, send } = announcing();
    put(s.work, "a/x.txt");
    await expect(send("my key sk-ant-abcdefghijk")).rejects.toThrow(/key or password/);
    await expect(send("x".repeat(201))).rejects.toThrow(/too long/);
    expect(fs.readdirSync(s.mirror)).toEqual([]);
    expect(told).toEqual([]);
  });

  it("keeps the share and says so when the announcement fails, with a clear line when the database does not have it yet", async () => {
    const { s, send } = announcing();
    put(s.work, "a/x.txt");
    const out = await send("note", async () => { throw new Error("Could not find the function public.record_area_share"); });
    expect(out).toMatchObject({ sent: ["a/x.txt"], announced: false });
    expect(out.announceProblem).toMatch(/Shared, but the announcement is unavailable/);
    put(s.work, "a/z.txt");
    expect((await send("note", async () => { throw new Error("network"); })).announceProblem).toMatch(/could not be told/);
  });
});

describe("what Share never does", () => {
  it("has no git, no command, no model and no agent path in its code", () => {
    const here = __dirname;
    for (const f of ["transport.ts", "cloud-transport.ts", "share-service.ts", "share-entries.ts"]) {
      const code = fs.readFileSync(path.join(here, f), "utf8").split("\n").filter((l) => /^\s*import /.test(l)).join("\n");
      expect(code, f).not.toMatch(/child_process|\/github\/|access\/git|providers\/|\/team\/|tool-engine|agent/);
    }
  });
});
