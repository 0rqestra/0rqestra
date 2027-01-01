import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gatewayClient, RunTokens, StorageClient, SupabaseProjectFiles } from "./production";

// The production adapters against stand-ins: Supabase Storage's REST API in memory, and the gateway.

const USER = "00000000-0000-4000-8000-0000000000aa";

// Supabase Storage's object API, as far as the worker uses it: read, upsert, delete, list (one level, folders without id).
function fakeStorage() {
  const objects = new Map<string, Buffer>();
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
    if (method === "GET") return objects.has(key) ? new Response(new Uint8Array(objects.get(key)!)) : new Response("{}", { status: 400 });
    if (method === "POST") { objects.set(key, Buffer.from(await new Response(init.body as ConstructorParameters<typeof Response>[0]).arrayBuffer())); return Response.json({ Key: key }); }
    if (method === "DELETE") { for (const k of (JSON.parse(String(init.body)) as { prefixes: string[] }).prefixes) objects.delete(k); return Response.json([]); }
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

  it("never leaves a listed file out of a run, and starts over when one is removed meanwhile", async () => {
    const s = fakeStorage();
    let broken = true;
    const fetch = (async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      if ((init.method ?? "GET") === "GET" && url.endsWith("/b.txt")) {
        if (broken) return new Response("{}", { status: 400 });
        s.objects.delete(`${USER}/p1/b.txt`);
      }
      return s.fetch(input, init);
    }) as typeof globalThis.fetch;
    const files = new SupabaseProjectFiles(new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch }));
    s.objects.set(`${USER}/p1/a.txt`, Buffer.from("a"));
    s.objects.set(`${USER}/p1/b.txt`, Buffer.from("b"));
    await expect(files.pull(USER, "p1", tmp(), "run-3")).rejects.toThrow(/b\.txt could not be read/);
    broken = false;
    const work = tmp();
    await files.pull(USER, "p1", work, "run-4");
    expect(fs.readdirSync(work)).toEqual(["a.txt"]);
    expect(Object.keys(JSON.parse(s.objects.get("_runs/run-4/base.json")!.toString()))).toEqual(["a.txt"]);
  });

  it("keeps an earlier conflict copy, and never writes over a file it cannot read", async () => {
    const s = fakeStorage();
    let unreadable = "";
    const fetch = (async (input: string | URL, init: RequestInit = {}) =>
      unreadable && (init.method ?? "GET") === "GET" && String(input).endsWith(unreadable) ? new Response("{}", { status: 400 }) : s.fetch(input, init)) as typeof globalThis.fetch;
    const files = new SupabaseProjectFiles(new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch }));
    s.objects.set(`${USER}/p1/mine.txt`, Buffer.from("base"));
    const work = tmp();
    await files.pull(USER, "p1", work, "run-5");
    write(work, "mine.txt", "run");
    write(work, "new.txt", "run's new");
    s.objects.set(`${USER}/p1/mine.txt`, Buffer.from("person"));
    s.objects.set(`${USER}/p1/mine.txt.from-cloud`, Buffer.from("an earlier copy, edited"));
    s.objects.set(`${USER}/p1/new.txt`, Buffer.from("person's new"));
    unreadable = "/new.txt";
    const out = await files.publish(USER, "p1", work, "run-5");
    expect(out.conflicts).toEqual(["mine.txt", "new.txt"]);
    expect(s.objects.get(`${USER}/p1/new.txt`)!.toString()).toBe("person's new");
    expect(s.objects.get(`${USER}/p1/mine.txt.from-cloud`)!.toString()).toBe("an earlier copy, edited");
    expect(s.objects.get(`${USER}/p1/mine.txt.from-cloud-2`)!.toString()).toBe("run");
    // Publishing again makes no third copy.
    await files.publish(USER, "p1", work, "run-5");
    expect(s.objects.has(`${USER}/p1/mine.txt.from-cloud-3`)).toBe(false);
  });

  it("never publishes a file that holds secrets, and leaves the person's own untouched", async () => {
    const s = fakeStorage();
    const files = new SupabaseProjectFiles(new StorageClient({ url: "https://x.supabase.co", serviceKey: "k", fetch: s.fetch }));
    s.objects.set(`${USER}/p1/.env`, Buffer.from("person"));
    s.objects.set(`${USER}/p1/server.pem`, Buffer.from("person"));
    const work = tmp();
    await files.pull(USER, "p1", work, "run-6");
    write(work, ".env", "changed by a command");
    fs.rmSync(path.join(work, "server.pem"));
    write(work, "api/.env", "made by a command");
    write(work, ".env.example", "KEY=");
    const out = await files.publish(USER, "p1", work, "run-6");
    expect(out).toEqual({ written: [".env.example"], deleted: [], conflicts: [] });
    expect(s.objects.get(`${USER}/p1/.env`)!.toString()).toBe("person");
    expect(s.objects.has(`${USER}/p1/server.pem`)).toBe(true);
    expect(s.objects.has(`${USER}/p1/api/.env`)).toBe(false);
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

