import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Hosting, type HostingBackend, type HostingRpc, type HostingTable } from "./hosting-client";

const ME = "00000000-0000-4000-8000-0000000000aa";
const OWNER = "00000000-0000-4000-8000-0000000000bb";
const RUN = "10000000-0000-4000-8000-000000000001";
const URL_OK = "https://padel-12345678.sites.test/";

function setup(rows: Partial<Record<HostingTable, unknown[]>> = {}, over: { userId?: string | null; fail?: string } = {}) {
  const calls: { fn: HostingRpc; args: Record<string, unknown> }[] = [];
  const selects: { table: HostingTable; query: string }[] = [];
  const opened: string[] = [];
  const backend: HostingBackend = {
    rpc(fn, args) {
      calls.push({ fn, args });
      if (over.fail) return Promise.reject(new Error(over.fail));
      return Promise.resolve(fn === "hosting_request" ? RUN : fn === "hosting_revoke_all" ? 3 : fn === "hosting_set_access" ? 2 : "link-id");
    },
    select(table, query) {
      selects.push({ table, query });
      return Promise.resolve(rows[table] ?? []);
    },
    userId: () => (over.userId === undefined ? ME : over.userId),
  };
  const hosting = new Hosting(backend, { openExternal: (u) => void opened.push(u) });
  return { hosting, calls, selects, opened };
}
const running = (owner = ME) => ({
  hosting_status: [{ owner_id: owner, status: { state: "running", version: 2, versions: [1, 2], lastError: null, log: ["ok"] }, url: URL_OK, updated_at: "2026-12-21T20:00:00Z" }],
  hosted_projects: [{ owner_id: owner, access: "private" }],
  hosting_requests: [{ action: "deploy", status: "done", message: "Version 2 is running." }],
});

describe("hosted projects in the window", () => {
  it("shows the state the worker reported, the access setting and the latest request", async () => {
    const v = await setup(running()).hosting.view("padel");
    expect(v).toMatchObject({ project: "padel", state: "running", version: 2, versions: [1, 2], url: URL_OK, access: "private", owned: true, lastError: null });
    expect(v.pending).toEqual({ action: "deploy", status: "done", message: "Version 2 is running." });
    expect((await setup().hosting.view("padel"))).toMatchObject({ state: "not_deployed", url: null, access: null, pending: null, owned: true });
  });

  it("asks only for the person's own request, and for rows of this project", async () => {
    const s = setup(running());
    await s.hosting.view("padel");
    expect(s.selects.map((x) => x.table).sort()).toEqual(["hosted_projects", "hosting_requests", "hosting_status"]);
    expect(s.selects.find((x) => x.table === "hosting_requests")!.query).toContain(`owner_id=eq.${ME}`);
    for (const x of s.selects) expect(x.query).toContain("project_id=eq.padel");
  });

  it("cleans what the database returns: odd states, a bad address, control characters, long text", async () => {
    const v = await setup({
      hosting_status: [{ owner_id: ME, status: { state: "exploding", version: "2", versions: [1, "x", 3], lastError: "e".repeat(1000), log: ["a\u001b[31mred\u0000", "x".repeat(900)] }, url: "http://insecure.test/" }],
    }).hosting.view("padel");
    expect(v).toMatchObject({ state: "not_deployed", version: null, versions: [1, 3], url: null });
    expect(v.lastError!.length).toBe(300);
    expect(v.log.map((l) => l.length)).toEqual([8, 400]);
    // eslint-disable-next-line no-control-regex
    expect(v.log[0]).not.toMatch(/[\u0000-\u0008\u001b]/);
    for (const bad of ["https://user:pw@x.test/", "https://x.test/path", "javascript:alert(1)", "https://x/"]) {
      expect((await setup({ hosting_status: [{ owner_id: ME, status: {}, url: bad }] }).hosting.view("padel")).url, bad).toBeNull();
    }
  });

  it("shows a member of a shared project the owner's project as theirs to look at, not to change", async () => {
    const s = setup({ ...running(OWNER), hosting_requests: [] });
    const v = await s.hosting.view("padel");
    expect(v).toMatchObject({ owned: false, state: "running", access: "private" });
    await expect(s.hosting.link("padel", 60)).rejects.toThrow(/Only the owner/);
    expect(s.calls).toEqual([]);
  });

  it("checks the project and the action before it asks the database", async () => {
    const s = setup();
    for (const p of ["", "../x", "a b", "x".repeat(65), 5, null]) await expect(s.hosting.view(p)).rejects.toThrow(/cannot be hosted/);
    await expect(s.hosting.request("padel", "delete")).rejects.toThrow(/not something/);
    await expect(s.hosting.request("padel", "stop", { start: "node a.js" })).rejects.toThrow(/not valid/);
    for (const bad of [{ strat: "x" }, { start: 5 }, { port: "3000" }, { start: "x".repeat(201) }, {}, [1]]) await expect(s.hosting.request("padel", "deploy", bad)).rejects.toThrow(/not valid/);
    expect(s.calls).toEqual([]);
    expect(await s.hosting.request("padel", "deploy", { start: "node a.js", port: 4000 })).toBe(RUN);
    expect(await s.hosting.request("padel", "stop")).toBe(RUN);
    expect(s.calls[0]).toEqual({ fn: "hosting_request", args: { p_project: "padel", p_action: "deploy", p_manual: { start: "node a.js", port: 4000 }, p_limits: {} } });
    expect(s.calls[1]!.args).toMatchObject({ p_action: "stop", p_manual: null });
  });

  it("turns database errors into plain sentences, never the raw error", async () => {
    const cases: [string, RegExp][] = [["hosting_off", /not switched on/], ["hosting_busy", /Wait until/], ["unknown_hosted_project", /Deploy the project first/], ["hosting_not_a_member", /member/], ["relation \"public.x\" does not exist", /could not do that/]];
    for (const [raw, re] of cases) await expect(setup({}, { fail: raw }).hosting.request("padel", "deploy")).rejects.toThrow(re);
    await expect(setup({}, { fail: "secret table name" }).hosting.request("padel", "deploy")).rejects.not.toThrow(/secret table/);
  });

  it("makes a link whose secret never leaves this computer except in the link itself, and gives the database only its hash", async () => {
    const s = setup(running());
    const fixed = Buffer.alloc(24, 7);
    const h = new Hosting({ rpc: (fn, args) => (s.calls.push({ fn, args }), Promise.resolve("id")), select: (t, q) => (s.selects.push({ table: t, query: q }), Promise.resolve(running()[t as keyof ReturnType<typeof running>] ?? [])), userId: () => ME }, { openExternal: () => undefined, random: () => fixed });
    const secret = fixed.toString("base64url");
    const link = await h.link("padel", 1440);
    expect(link).toEqual({ url: `${URL_OK}__orq/link?k=${secret}`, minutes: 1440 });
    expect(secret).toMatch(/^[A-Za-z0-9_-]{20,128}$/);
    const sent = s.calls.at(-1)!;
    expect(sent).toEqual({ fn: "hosting_create_link", args: { p_project: "padel", p_ttl_minutes: 1440, p_token_hash: `\\x${createHash("sha256").update(secret).digest("hex")}` } });
    expect(JSON.stringify(sent)).not.toContain(secret);
    // Two links are two secrets.
    const a = await s.hosting.link("padel", 60);
    const b = await s.hosting.link("padel", 60);
    expect(a.url).not.toBe(b.url);
  });

  it("will not make a link outside 5 minutes to 30 days, or for a project with no working address", async () => {
    const s = setup(running());
    for (const m of [0, 4, 43_201, 1.5, "60", Number.NaN]) await expect(s.hosting.link("padel", m)).rejects.toThrow(/5 minutes to 30 days/);
    const stopped = setup({ ...running(), hosting_status: [{ owner_id: ME, status: { state: "stopped" }, url: URL_OK }] });
    await expect(stopped.hosting.link("padel", 60)).rejects.toThrow(/no address yet/);
    await expect(setup().hosting.link("padel", 60)).rejects.toThrow(/no address yet/);
    expect(s.calls).toEqual([]);
  });

  it("opens the project in the browser through a five-minute link, and only through one", async () => {
    const s = setup(running());
    await s.hosting.open("padel");
    expect(s.opened).toHaveLength(1);
    expect(s.opened[0]).toMatch(/^https:\/\/padel-12345678\.sites\.test\/__orq\/link\?k=[A-Za-z0-9_-]{20,128}$/);
    expect(s.calls.at(-1)!.args).toMatchObject({ p_ttl_minutes: 5 });
  });

  it("sets access, and only to a way the database knows, with a shared project when it is shared", async () => {
    const s = setup();
    const SHARED = "30000000-0000-4000-8000-000000000002";
    expect(await s.hosting.setAccess("padel", "public")).toBe(2);
    expect(await s.hosting.setAccess("padel", "shared", SHARED)).toBe(2);
    expect(s.calls.map((c) => c.args)).toEqual([{ p_project: "padel", p_access: "public", p_shared: null }, { p_project: "padel", p_access: "shared", p_shared: SHARED }]);
    await expect(s.hosting.setAccess("padel", "everyone")).rejects.toThrow(/not a way/);
    await expect(s.hosting.setAccess("padel", "shared")).rejects.toThrow(/Choose the shared project/);
    await expect(s.hosting.setAccess("padel", "shared", "nope")).rejects.toThrow(/Choose the shared project/);
    await expect(s.hosting.setAccess("padel", "private", SHARED)).rejects.toThrow(/Choose the shared project/);
    expect(await s.hosting.revoke("padel")).toBe(3);
  });

  it("is unavailable, and refuses everything, when nobody is signed in", async () => {
    const s = setup({}, { userId: null });
    expect(s.hosting.available()).toBe(false);
    await expect(s.hosting.view("padel")).rejects.toThrow(/Sign in/);
    await expect(s.hosting.link("padel", 60)).rejects.toThrow(/Sign in/);
    expect(setup().hosting.available()).toBe(true);
  });
});
