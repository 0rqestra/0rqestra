import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { gatewayClient, RunTokens, StorageClient, SupabaseProjectFiles } from "./production";

// The production adapters against stand-ins: Supabase Storage's REST API in memory, and the gateway.

const USER = "00000000-0000-4000-8000-0000000000aa";

const md5 = (b: Buffer) => createHash("md5").update(b).digest("hex");

// Supabase Storage's object API, as far as the worker uses it: read, upsert, delete, list (one level, folders without id),
// with the conditional writes and marked deletes of 20261229100000_cloud_file_conditional_write.sql.
// `before` runs as a request arrives, before it takes effect: another person's change at that very moment.
function fakeStorage(before: (method: string, key: string) => void = () => {}) {
  const objects = new Map<string, Buffer>();
  const marked = new Map<string, Buffer>();
  const auth: string[] = [];
  const fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    auth.push(String((init.headers as Record<string, string>).authorization));
    const m = url.pathname.match(/^\/storage\/v1\/object\/(list\/)?cloud-projects\/?(.*)$/);
    if (!m) return new Response("no", { status: 404 });
    const key = decodeURIComponent(m[2] ?? "");
    const method = init.method ?? "GET";
    if (m[1]) {
      const { prefix } = JSON.parse(String(init.body)) as { prefix: string };
      const p = prefix ? `${prefix}/` : "";
      const names = new Map<string, string | null>();
      for (const k of objects.keys()) {
        if (!k.startsWith(p)) continue;
        const rest = k.slice(p.length);
        const [first, ...more] = rest.split("/");
        names.set(first!, more.length ? null : "id");
      }
      return Response.json([...names].sort().map(([name, id]) => ({ name, id })));
    }
    before(method, key);
    if (method === "GET") return objects.has(key) ? new Response(new Uint8Array(objects.get(key)!), { headers: { etag: `"${md5(objects.get(key)!)}"` } }) : new Response("{}", { status: 400 });
    if (method === "POST") {
      const given = (init.headers as Record<string, string>)["x-metadata"];
      const about = given ? (JSON.parse(Buffer.from(given, "base64").toString()) as { orq_expect: string; orq_remove?: boolean }) : null;
      const there = objects.get(key);
      if (about && about.orq_expect !== (there ? md5(there) : "none")) return Response.json({ statusCode: "409", error: "Duplicate", message: "The resource already exists" }, { status: 400 });
      objects.set(key, Buffer.from(await new Response(init.body as ConstructorParameters<typeof Response>[0]).arrayBuffer()));
      if (about?.orq_remove) marked.set(key, objects.get(key)!);
      return Response.json({ Key: key });
    }
    if (method === "DELETE") {
      const names = (JSON.parse(String(init.body)) as { prefixes: string[] }).prefixes.filter((k) => objects.has(k) && (k.startsWith("_runs/") || marked.get(k) === objects.get(k)));
      for (const k of names) objects.delete(k);
      return Response.json(names.map((name) => ({ name })));
    }
    return new Response("no", { status: 405 });
  }) as typeof globalThis.fetch;
  return { objects, auth, fetch };
}

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "orq-prod-")); dirs.push(d); return d; };
const write = (root: string, rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

describe("project files in Supabase Storage", () => {
  it("pulls the person's project, keeps checkpoints by content, and publishes only the run's changes, with conflicts kept", async () => {
    const s = fakeStorage();
    const store = new StorageClient({ url: "https://x.supabase.co", apiKey: "anon", workerToken: "worker-jwt", fetch: s.fetch });
    const files = new SupabaseProjectFiles(store);
    s.objects.set(`${USER}/p1/index.html`, Buffer.from("<h1>v1</h1>"));
    s.objects.set(`${USER}/p1/css/site.css`, Buffer.from("body{}"));
    s.objects.set(`${USER}/p1/old.txt`, Buffer.from("old"));
    s.objects.set(`${USER}/p1/mine.txt`, Buffer.from("person"));
    const work = tmp();
    await files.pull(USER, "p1", work, "run-1");
    expect(fs.readFileSync(path.join(work, "css/site.css"), "utf8")).toBe("body{}");
    // The run works.
    write(work, "index.html", "<h1>v2</h1>");
    write(work, "app.js", "x");
    write(work, "mine.txt", "run");
    write(work, "node_modules/big.js", "dep");
    fs.rmSync(path.join(work, "old.txt"));
    const digest = await files.checkpoint("run-1", 1, work);
    // Another worker resumes from exactly that checkpoint.
    const other = tmp();
    expect(await new SupabaseProjectFiles(store).restore("run-1", 1, other, digest)).toBe(true);
    expect(fs.readFileSync(path.join(other, "index.html"), "utf8")).toBe("<h1>v2</h1>");
    expect(fs.existsSync(path.join(other, "node_modules"))).toBe(false);
    // A checkpoint changed in storage, or none named: nothing is restored.
    const blob = [...s.objects.keys()].find((k) => k.startsWith("_runs/run-1/blobs/") && s.objects.get(k)!.toString() === "x")!;
    s.objects.set(blob, Buffer.from("tampered"));
    expect(await new SupabaseProjectFiles(store).restore("run-1", 1, tmp(), digest)).toBe(false);
    expect(await new SupabaseProjectFiles(store).restore("run-1", 1, tmp())).toBe(false);
    s.objects.set(blob, Buffer.from("x"));
    // Meanwhile the person changed mine.txt.
    s.objects.set(`${USER}/p1/mine.txt`, Buffer.from("person v2"));
    const out = await files.publish(USER, "p1", work, "run-1");
    expect(out).toEqual({ written: ["app.js", "index.html"], deleted: ["old.txt"], conflicts: ["mine.txt"] });
    expect(s.objects.get(`${USER}/p1/mine.txt`)!.toString()).toBe("person v2");
    expect(s.objects.get(`${USER}/p1/mine.txt.from-cloud`)!.toString()).toBe("run");
    expect(s.objects.has(`${USER}/p1/node_modules/big.js`)).toBe(false);
    await files.dropCheckpoint("run-1");
    expect([...s.objects.keys()].some((k) => k.startsWith("_runs/run-1/"))).toBe(false);
    // Always as the worker's role, never anything else.
    expect(new Set(s.auth)).toEqual(new Set(["Bearer worker-jwt"]));
    await expect(files.pull("not-a-user", "p1", tmp(), "r")).rejects.toThrow(/Invalid project/);
    await expect(files.checkpoint("../x", 1, work)).rejects.toThrow(/Invalid run/);
  });

  it("keeps the copy of an earlier conflict, never takes a name the run itself uses, and saves the same copy once", async () => {
    const s = fakeStorage();
    const files = new SupabaseProjectFiles(new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: s.fetch }));
    const at = (rel: string) => s.objects.get(`${USER}/p1/${rel}`)?.toString();
    s.objects.set(`${USER}/p1/a.txt`, Buffer.from("base"));
    const first = tmp();
    const second = tmp();
    await files.pull(USER, "p1", first, "run-1");
    await files.pull(USER, "p1", second, "run-2");
    s.objects.set(`${USER}/p1/a.txt`, Buffer.from("person"));
    write(first, "a.txt", "run 1");
    await files.publish(USER, "p1", first, "run-1");
    // Published again after a lost answer: the copy is already there.
    await files.publish(USER, "p1", first, "run-1");
    write(second, "a.txt", "run 2");
    write(second, "a.txt.from-cloud-2", "the run's own file");
    await files.publish(USER, "p1", second, "run-2");
    expect([at("a.txt"), at("a.txt.from-cloud"), at("a.txt.from-cloud-2"), at("a.txt.from-cloud-3")]).toEqual(["person", "run 1", "the run's own file", "run 2"]);
    expect([...s.objects.keys()].filter((k) => k.startsWith(USER))).toHaveLength(4);
  });

  it("keeps a file another person creates, changes or removes between the check and the write", async () => {
    const at = (rel: string) => s.objects.get(`${USER}/p1/${rel}`)?.toString();
    let armed = false;
    const did = new Set<string>();
    const s = fakeStorage((method, key) => {
      const once = (id: string, change: () => void) => { if (armed && !did.has(id)) { did.add(id); change(); } };
      const person = (rel: string, text = "person") => s.objects.set(`${USER}/p1/${rel}`, Buffer.from(text));
      if (method === "POST" && key.endsWith("/new.txt")) once("new", () => person("new.txt"));
      if (method === "POST" && key.endsWith("/new.txt.from-cloud")) once("copy", () => person("new.txt.from-cloud"));
      if (method === "POST" && key.endsWith("/edit.txt")) once("edit", () => person("edit.txt"));
      if (method === "POST" && key.endsWith("/removed.txt")) once("removed", () => s.objects.delete(`${USER}/p1/removed.txt`));
      if (method === "POST" && key.endsWith("/same.txt")) once("same", () => person("same.txt", "run"));
      if (method === "POST" && key.endsWith("/gone-1.txt")) once("gone-1", () => person("gone-1.txt"));
      if (method === "DELETE") once("gone-2", () => person("gone-2.txt"));
    });
    const files = new SupabaseProjectFiles(new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: s.fetch }));
    for (const f of ["edit.txt", "removed.txt", "same.txt", "gone-1.txt", "gone-2.txt", "gone-3.txt"]) s.objects.set(`${USER}/p1/${f}`, Buffer.from("base"));
    const work = tmp();
    await files.pull(USER, "p1", work, "run-1");
    for (const f of ["new.txt", "edit.txt", "removed.txt", "same.txt"]) write(work, f, "run");
    for (const f of ["gone-1.txt", "gone-2.txt", "gone-3.txt"]) fs.rmSync(path.join(work, f));
    armed = true;
    expect(await files.publish(USER, "p1", work, "run-1")).toEqual({ written: [], deleted: ["gone-3.txt"], conflicts: ["edit.txt", "gone-1.txt", "gone-2.txt", "new.txt", "removed.txt"] });
    expect(did.size).toBe(7);
    expect([at("new.txt"), at("new.txt.from-cloud"), at("new.txt.from-cloud-2")]).toEqual(["person", "person", "run"]);
    expect([at("edit.txt"), at("edit.txt.from-cloud")]).toEqual(["person", "run"]);
    expect([at("removed.txt"), at("removed.txt.from-cloud")]).toEqual([undefined, "run"]);
    expect([at("same.txt"), at("same.txt.from-cloud")]).toEqual(["run", undefined]);
    expect([at("gone-1.txt"), at("gone-2.txt"), at("gone-3.txt")]).toEqual(["person", "person", undefined]);
  });

  it("stops on a storage error that is not a conflict", async () => {
    const s = fakeStorage();
    const store = new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: (async (input: string | URL, init?: RequestInit) =>
      init?.method === "POST" && String(input).endsWith("/p1/a.txt") ? Response.json({ statusCode: "500", error: "Internal" }, { status: 500 }) : s.fetch(input, init)) as typeof globalThis.fetch });
    const files = new SupabaseProjectFiles(store);
    const work = tmp();
    await files.pull(USER, "p1", work, "run-1");
    write(work, "a.txt", "run");
    await expect(files.publish(USER, "p1", work, "run-1")).rejects.toThrow(/Storage write failed \(500\)/);
  });

  it("never overwrites or deletes a file of the person's that it cannot read", async () => {
    const s = fakeStorage();
    let unreadable = false;
    const files = new SupabaseProjectFiles(new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: (async (input: string | URL, init?: RequestInit) => {
      if (unreadable && !init?.method && /\/p1\/(new|gone)\.txt$/.test(String(input))) return new Response("{}", { status: 400 });
      return s.fetch(input, init);
    }) as typeof globalThis.fetch }));
    const at = (rel: string) => s.objects.get(`${USER}/p1/${rel}`)?.toString();
    s.objects.set(`${USER}/p1/gone.txt`, Buffer.from("base"));
    const work = tmp();
    await files.pull(USER, "p1", work, "run-1");
    // Both make new.txt, and the run deletes gone.txt; the person's files cannot be read just then.
    s.objects.set(`${USER}/p1/new.txt`, Buffer.from("person"));
    write(work, "new.txt", "run");
    fs.rmSync(path.join(work, "gone.txt"));
    unreadable = true;
    expect(await files.publish(USER, "p1", work, "run-1")).toEqual({ written: [], deleted: [], conflicts: ["gone.txt", "new.txt"] });
    expect([at("new.txt"), at("new.txt.from-cloud"), at("gone.txt")]).toEqual(["person", "run", "base"]);
  });

  it("stops when a listed file cannot be read, and starts over when it was removed meanwhile", async () => {
    const s = fakeStorage();
    let onRead = (): boolean => true;
    let reads = 0;
    const store = new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: (async (input: string | URL, init?: RequestInit) => {
      const key = decodeURIComponent(new URL(String(input)).pathname);
      if (!init?.method && key.endsWith("/b.txt")) { reads += 1; if (!onRead()) return new Response("{}", { status: 400 }); }
      return s.fetch(input, init);
    }) as typeof globalThis.fetch });
    const files = new SupabaseProjectFiles(store);
    for (const f of ["a.txt", "b.txt"]) s.objects.set(`${USER}/p1/${f}`, Buffer.from(f));
    onRead = () => false;
    await expect(files.pull(USER, "p1", tmp(), "run-4")).rejects.toThrow(/b\.txt is in the project's file list but could not be read/);
    expect(reads).toBe(3);
    expect(s.objects.has("_runs/run-4/base.json")).toBe(false);
    // The person removes both files while they are copied: the run gets the project as it is after that.
    onRead = () => { for (const f of ["a.txt", "b.txt"]) s.objects.delete(`${USER}/p1/${f}`); s.objects.set(`${USER}/p1/c.txt`, Buffer.from("c")); return false; };
    const work = tmp();
    await files.pull(USER, "p1", work, "run-5");
    expect(fs.readdirSync(work)).toEqual(["c.txt"]);
    expect(Object.keys(JSON.parse(s.objects.get("_runs/run-5/base.json")!.toString()) as object)).toEqual(["c.txt"]);
  });

  it("keeps only the run's own files in a checkpoint, also when the folder changes while it is made", async () => {
    const s = fakeStorage();
    const work = tmp();
    const other = tmp();
    write(work, "a.txt", "first");
    write(work, "sub/b.txt", "second");
    write(other, "b.txt", "not the run's");
    // The run's container is still working: the folder changes after the first file is saved.
    let changed = false;
    const store = new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: (async (input: string | URL, init?: RequestInit) => {
      if (!changed && String(input).includes("/blobs/")) {
        changed = true;
        fs.renameSync(path.join(work, "sub"), path.join(work, "was-sub"));
        fs.symlinkSync(other, path.join(work, "sub"));
      }
      return s.fetch(input, init);
    }) as typeof globalThis.fetch });
    await new SupabaseProjectFiles(store).checkpoint("run-3", 1, work);
    expect(changed).toBe(true);
    const kept = [...s.objects].filter(([k]) => k.includes("/blobs/")).map(([, v]) => v.toString());
    expect(kept).toEqual(["first"]);
  });

  it("never deletes a file that is left out when the run's work is saved, also when the run no longer has it", async () => {
    const s = fakeStorage();
    const files = new SupabaseProjectFiles(new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: s.fetch }));
    const kept = [".claude/settings.json", ".mcp.json", "app/.VSCode/tasks.json", "app/target/notes.txt", "node_modules/a.js"];
    for (const f of [...kept, "old.txt"]) s.objects.set(`${USER}/p1/${f}`, Buffer.from("person"));
    const work = tmp();
    await files.pull(USER, "p1", work, "run-1");
    fs.rmSync(path.join(work, "old.txt"));
    const expected = { written: [], deleted: ["old.txt"], conflicts: [] };
    expect(await files.publish(USER, "p1", work, "run-1")).toEqual(expected);
    // A resumed run comes from a checkpoint, which has no dependencies or build output.
    s.objects.set(`${USER}/p1/old.txt`, Buffer.from("person"));
    const digest = await files.checkpoint("run-1", 1, work);
    const resumed = tmp();
    expect(await files.restore("run-1", 1, resumed, digest)).toBe(true);
    expect(fs.existsSync(path.join(resumed, "app/target"))).toBe(false);
    expect(await files.publish(USER, "p1", resumed, "run-1")).toEqual(expected);
    expect([...s.objects.keys()].filter((k) => k.startsWith(USER)).sort()).toEqual(kept.map((f) => `${USER}/p1/${f}`).sort());
  });

  it("keeps the person's files, as conflicts, where the run left a link or a folder that cannot be read", async () => {
    const s = fakeStorage();
    const files = new SupabaseProjectFiles(new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: s.fetch }));
    for (const f of ["file.txt", "linked/a.txt", "closed/b.txt", "gone/c.txt", "folder"]) s.objects.set(`${USER}/p1/${f}`, Buffer.from("person"));
    const work = tmp();
    await files.pull(USER, "p1", work, "r1");
    for (const f of ["file.txt", "linked", "gone", "folder"]) fs.rmSync(path.join(work, f), { recursive: true });
    fs.symlinkSync("nowhere", path.join(work, "file.txt"));
    // Also a link to a folder without the file: what is behind a link says nothing about the person's file.
    fs.symlinkSync("closed", path.join(work, "linked"));
    fs.mkdirSync(path.join(work, "folder"));
    // Closed the way the system does it (a test run as root can read any folder).
    const closed = path.join(work, "closed");
    const refuse = (p: fs.PathLike, below: string) => { if (String(p).startsWith(below)) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); };
    const { readdirSync, lstatSync } = fs;
    const spies = [
      vi.spyOn(fs, "readdirSync").mockImplementation(((p: fs.PathLike, o: never) => { refuse(p, closed); return readdirSync(p, o); }) as never),
      vi.spyOn(fs, "lstatSync").mockImplementation(((p: fs.PathLike, o: never) => { refuse(p, closed + path.sep); return lstatSync(p, o); }) as never),
    ];
    try {
      expect(await files.publish(USER, "p1", work, "r1")).toEqual({ written: [], deleted: ["folder", "gone/c.txt"], conflicts: ["closed/b.txt", "file.txt", "linked/a.txt"] });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    for (const f of ["file.txt", "linked/a.txt", "closed/b.txt"]) expect(s.objects.get(`${USER}/p1/${f}`)?.toString()).toBe("person");
  });

  it("keeps those files also when the run goes on from a checkpoint, which has no links or closed folders", async () => {
    const given = ["file.txt", "linked/a.txt", "closed/b.txt", "gone/c.txt", "again/d.txt"];
    const s = fakeStorage();
    const store = new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: s.fetch });
    for (const f of given) s.objects.set(`${USER}/p1/${f}`, Buffer.from("person"));
    // Every attempt is a worker of its own, that knows only what is stored.
    const worker = () => new SupabaseProjectFiles(store);
    const work = tmp();
    const first = worker();
    await first.pull(USER, "p1", work, "r1");
    for (const f of ["file.txt", "linked", "gone", "again"]) fs.rmSync(path.join(work, f), { recursive: true });
    fs.symlinkSync("nowhere", path.join(work, "file.txt"));
    fs.symlinkSync("closed", path.join(work, "linked"));
    fs.symlinkSync("closed", path.join(work, "again"));
    // Closed the way the system does it (a test run as root can read any folder).
    const closed = path.join(work, "closed");
    const refuse = (p: fs.PathLike, below: string) => { if (String(p).startsWith(below)) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); };
    const { readdirSync, lstatSync } = fs;
    const spies = [
      vi.spyOn(fs, "readdirSync").mockImplementation(((p: fs.PathLike, o: never) => { refuse(p, closed); return readdirSync(p, o); }) as never),
      vi.spyOn(fs, "lstatSync").mockImplementation(((p: fs.PathLike, o: never) => { refuse(p, closed + path.sep); return lstatSync(p, o); }) as never),
    ];
    let digest: string;
    try {
      digest = await first.checkpoint("r1", 1, work);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const work2 = tmp();
    const second = worker();
    expect(await second.restore("r1", 1, work2, digest)).toBe(true);
    expect(fs.readdirSync(work2)).toEqual([]);
    // Written again and then removed: that the run really did remove.
    write(work2, "again/d.txt", "run");
    await second.checkpoint("r1", 2, work2);
    fs.rmSync(path.join(work2, "again"), { recursive: true });
    // Restarted once more: the second checkpoint still knows what the first one could not see.
    digest = await second.checkpoint("r1", 2, work2);
    const work3 = tmp();
    const third = worker();
    expect(await third.restore("r1", 2, work3, digest)).toBe(true);
    expect(await third.publish(USER, "p1", work3, "r1")).toEqual({ written: [], deleted: ["again/d.txt", "gone/c.txt"], conflicts: ["closed/b.txt", "file.txt", "linked/a.txt"] });
    for (const f of ["file.txt", "linked/a.txt", "closed/b.txt"]) expect(s.objects.get(`${USER}/p1/${f}`)?.toString()).toBe("person");
  });

  it("never writes outside the run's folder, whatever names are in storage", async () => {
    const s = fakeStorage();
    const files = new SupabaseProjectFiles(new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: s.fetch }));
    s.objects.set(`${USER}/p1/ok.txt`, Buffer.from("ok"));
    s.objects.set(`${USER}/p1/../../escape.txt`, Buffer.from("no"));
    const work = tmp();
    await files.pull(USER, "p1", work, "run-2");
    expect(fs.readdirSync(work)).toEqual(["ok.txt"]);
  });
});

describe("the AI gateway with the run's token", () => {
  it("sends the run token, never a sign-in, and renews it before it runs out", async () => {
    let now = 0;
    let issued = 0;
    const tokens = new RunTokens({ runToken: async () => `orqrun_${String(++issued).padStart(64, "0")}` }, "run-1", "w1", () => now);
    const seen: Record<string, string>[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      const sse = 'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
      return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof globalThis.fetch;
    const client = gatewayClient({ url: "https://x.supabase.co", apiKey: "anon", tokens, fetch });
    const ask = () => client.turn({ model: "m", system: "s", messages: [{ role: "user", content: "hi" }], tools: [], maxTokens: 10, reasoning: null, metadata: {}, signal: new AbortController().signal } as never);
    expect((await ask()).text).toBe("hi");
    await ask();
    expect(issued).toBe(1);
    now += 46 * 60_000;
    await ask();
    expect(issued).toBe(2);
    expect(seen[0]).toMatchObject({ apikey: "anon", authorization: "Bearer anon", "x-orqestra-run-token": `orqrun_${"1".padStart(64, "0")}` });
    expect(seen[2]!["x-orqestra-run-token"]).toBe(`orqrun_${"2".padStart(64, "0")}`);
  });
});

describe("reads that the edge cache cannot answer", () => {
  it("asks for a URL of its own every time when it is told to, and for the plain one otherwise", async () => {
    const seen: string[] = [];
    const fetcher = ((url: string) => { seen.push(url); return Promise.resolve(new Response("x", { status: 200 })); }) as unknown as typeof fetch;
    const fresh = new StorageClient({ url: "https://x.supabase.co", apiKey: "anon", workerToken: "t", bucket: "workspaces", fresh: true, fetch: fetcher });
    await fresh.get("p/blobs/a");
    await fresh.get("p/blobs/a");
    expect(seen[0]).toMatch(/^https:\/\/x\.supabase\.co\/storage\/v1\/object\/workspaces\/p\/blobs\/a\?fresh=[0-9a-z]+$/);
    expect(seen[1]).not.toBe(seen[0]);
    const plain = new StorageClient({ url: "https://x.supabase.co", apiKey: "anon", workerToken: "t", bucket: "workspaces", fetch: fetcher });
    await plain.get("p/blobs/a");
    expect(seen[2]).toBe("https://x.supabase.co/storage/v1/object/workspaces/p/blobs/a");
  });
});

