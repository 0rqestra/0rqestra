// End to end through HostingService and HostingController with a fake docker and a fake backend: several owners, server apps
// beside static sites, concurrent calls, sleep and wake, restarts of the worker, and what is told to the database and the app.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Docker } from "../docker";
import { HostingController, HostingError, type HostingOptions } from "./controller";
import { detectHosting } from "./detect";
import { routeTable } from "./routing";
import { HostingService, type HostingAction, type HostingBackend, type HostingCapacity, type HostingRequest, type HostingSource } from "./service";

const A = "00000000-0000-4000-8000-0000000000aa";
const B = "00000000-0000-4000-8000-0000000000bb";
const NODE = { "package.json": JSON.stringify({ scripts: { start: "node server.js" } }), "server.js": "x" };
const SITE = { "index.html": "<p>hi</p>" };
const nodePlan = detectHosting({ packageJson: JSON.parse(NODE["package.json"]) as unknown, files: ["package.json", "server.js"] });
const sitePlan = detectHosting({ packageJson: null, files: ["index.html"] });

// A docker that remembers what runs. Every call takes a few turns of the event loop, so that calls made together interleave.
function fakeDocker(turns: () => number) {
  const up = new Set<string>();
  const dead = new Set<string>();
  const nets = new Set<string>();
  const state = { onCall: (): void => undefined, secretsDown: false };
  const run: Docker["run"] = async (args) => {
    for (let i = turns(); i > 0; i--) await new Promise<void>((r) => setImmediate(r));
    state.onCall();
    const out = (code: number, stdout = "") => ({ code, stdout, stderr: "" });
    const [c, sub] = args;
    if (c === "network") {
      if (sub === "inspect") return out(nets.has(args[2]!) ? 0 : 1);
      if (sub === "create") nets.add(args.at(-1)!);
      if (sub === "rm") nets.delete(args[2]!);
      if (sub === "ls") return out(0, [...nets].join("\n"));
      return out(0);
    }
    if (c === "run") {
      if (!args.includes("--rm")) {
        const name = args[args.indexOf("--name") + 1]!;
        up.add(name);
        dead.delete(name);
      }
      return out(0, "id\n");
    }
    if (c === "rm") {
      up.delete(args.at(-1)!);
      dead.delete(args.at(-1)!);
      return out(0);
    }
    if (c === "ps") {
      const label = args.find((a) => a.startsWith("label=dev.orqestra.project="))?.split("=")[2];
      return out(0, [...up].filter((n) => label === undefined || n.startsWith(`orq-host-${label}-v`)).join("\n"));
    }
    if (c === "inspect") {
      const name = args[1]!;
      if (args.includes("{{.State.Running}} {{.State.ExitCode}}")) return up.has(name) ? out(0, dead.has(name) ? "false 1" : "true 0") : out(1);
      return out(0, "172.30.0.2\n");
    }
    return out(0);
  };
  const docker: Docker = { run, start: () => { throw new Error("not used"); } };
  return { docker, up, dead, state };
}

let tmp = "";
let now = 1_000;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-capacity-"));
  fs.mkdirSync(path.join(tmp, "work"));
  now = 1_000;
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const controllerFor = (docker: Docker, more: Partial<HostingOptions> = {}) =>
  new HostingController({ docker, root: path.join(tmp, "hosting"), user: "1000:1000", now: () => now, sleep: () => Promise.resolve(), healthAttempts: 2, probe: () => Promise.resolve(true), check: () => Promise.resolve({ state: "basic", checks: [] }), ...more });

const folder = (name: string, files: Record<string, string>): string => {
  const dir = path.join(tmp, "src", name);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
};

function world(more: Partial<HostingOptions> = {}) {
  const fake = fakeDocker(() => 0);
  const queue: HostingRequest[] = [];
  const finished: { status: string; message: string }[] = [];
  const statuses = new Map<string, Record<string, unknown>>();
  const capacities: HostingCapacity[] = [];
  const files = new Map<string, Record<string, string>>();
  const backend: HostingBackend = {
    claim: () => Promise.resolve(queue.shift() ?? null),
    finish: (_id, _w, status, message) => (finished.push({ status, message }), Promise.resolve(true)),
    report: (owner, project, status) => (statuses.set(`${owner}/${project}`, status), Promise.resolve()),
    reportCapacity: (_w, c) => (capacities.push(JSON.parse(JSON.stringify(c)) as HostingCapacity), Promise.resolve()),
  };
  const source: HostingSource = {
    pull(owner, project, into) {
      for (const [rel, text] of Object.entries(files.get(`${owner}/${project}`) ?? {})) fs.writeFileSync(path.join(into, rel), text);
      return Promise.resolve();
    },
  };
  let n = 0;
  const make = (options: Partial<HostingOptions> = {}) => {
    const controller: HostingController = controllerFor(fake.docker, { maxProjects: 3, maxPerUser: 2, maxSites: 3, maxSitesPerUser: 2, ownerOf: (k): string | null => service.ownerOf(k), ...more, ...options });
    const service: HostingService = new HostingService({ controller, backend, source, worker: "w1", workdir: path.join(tmp, "work"), stateFile: path.join(tmp, "state.json"), urlOf: (k) => `https://${k}.test/` });
    return { controller, service };
  };
  const first = make();
  const ask = async (service: HostingService, owner: string, project: string, action: HostingAction, content?: Record<string, string>) => {
    if (content) files.set(`${owner}/${project}`, content);
    queue.push({ id: `10000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, ownerId: owner, projectId: project, action, manual: undefined, limits: {} });
    await service.runOnce();
    return finished.at(-1)!;
  };
  return { ...first, make, ask, fake, statuses, capacities };
}

describe("several owners, server apps beside static sites", () => {
  it("keeps the per-owner and total limits apart for each kind, and words a refusal so that the app knows it", async () => {
    const ui = "../../../desktop/src/ui/hosting-overview.mjs";
    const { isCapacityRefusal, capacityNote } = (await import(ui)) as { isCapacityRefusal: (m: string) => boolean; capacityNote: (m: string, c: unknown) => string | null };
    const w = world();
    const go = (o: string, p: string, c: Record<string, string>) => w.ask(w.service, o, p, "deploy", c);
    expect((await go(A, "a1", NODE)).status).toBe("done");
    expect((await go(A, "a2", NODE)).status).toBe("done");
    const mine = await go(A, "a3", NODE);
    expect(mine.message).toBe("You already run 2 server apps, which is your limit. Stop one of yours first.");
    expect((await go(A, "s1", SITE)).status).toBe("done");
    expect((await go(A, "s2", SITE)).status).toBe("done");
    const mySites = await go(A, "s3", SITE);
    expect((await go(B, "b1", NODE)).status).toBe("done");
    const total = await go(B, "b2", NODE);
    expect(total.message).toBe("The hosting server is full: 3 of 3 server apps are running. Stop one of yours, or try again later.");
    expect((await go(B, "bs1", SITE)).status).toBe("done");
    const totalSites = await go(B, "bs2", SITE);
    for (const r of [mine, mySites, total, totalSites]) {
      expect(r.status).toBe("failed");
      expect(isCapacityRefusal(r.message), r.message).toBe(true);
      // No other account or project is named.
      expect(r.message).not.toMatch(/a1|a2|b1|00000000/);
    }
    const room = { containers: { used: 0, max: 3, mine: 0, perUser: 2 }, sites: { used: 3, max: 3, mine: 0, perUser: 2 } };
    expect(capacityNote(mine.message, room)).not.toBeNull();
    expect(capacityNote(mySites.message, room)).toBeNull();
    // Stopping one makes room for the other owner, and stop then start of one's own works.
    await w.ask(w.service, A, "a1", "stop");
    expect((await go(B, "b2", NODE)).status).toBe("done");
    expect((await w.ask(w.service, A, "a1", "start")).status).toBe("failed");
    await w.ask(w.service, B, "b2", "stop");
    expect((await w.ask(w.service, A, "a1", "start")).status).toBe("done");
    expect((await w.ask(w.service, A, "a1", "restart")).message).toBe("Restarted.");
    await go(A, "a1", NODE);
    expect((await w.ask(w.service, A, "a1", "rollback")).message).toBe("Back to version 1.");
    expect(w.controller.capacity().containers.used).toBe(3);
    expect(w.fake.up.size).toBe(3);
  });

  it("comes back from the saved state, and lets the excess sleep when the limits are lower", async () => {
    const w = world();
    for (const [o, p, c] of [[A, "a1", NODE], [A, "a2", NODE], [B, "b1", NODE], [A, "s1", SITE]] as const) await w.ask(w.service, o, p, "deploy", c);
    const same = w.make();
    expect(await same.service.resume()).toEqual({ restored: 4, removed: 0 });
    expect(same.controller.capacity().containers.used).toBe(3);
    expect(same.controller.capacity().sites.used).toBe(1);
    const lower = w.make({ maxProjects: 1 });
    expect(await lower.service.resume()).toEqual({ restored: 4, removed: 2 });
    expect(lower.controller.capacity().containers.used).toBe(1);
    const asleep = lower.service.statuses().filter((s) => s.asleep);
    expect(asleep).toHaveLength(2);
    expect(await lower.controller.wake(asleep[0]!.project)).toBe(false);
    expect(lower.controller.status(asleep[0]!.project)).toMatchObject({ asleep: true, state: "stopped" });
  });
});

describe("sleep and wake", () => {
  const idle = async (secretsFail: { on: boolean }) => {
    const fake = fakeDocker(() => 0);
    const c = controllerFor(fake.docker, { idleStopMs: 60_000, secretsFor: () => (secretsFail.on ? Promise.reject(new Error("db down")) : Promise.resolve({})) });
    await c.deploy("padel", folder("padel", NODE), nodePlan);
    now += 61_000;
    await c.tick();
    expect(c.status("padel")).toMatchObject({ state: "stopped", asleep: true });
    expect(c.capacity().containers.used).toBe(0);
    return c;
  };

  it("sleeps, gives its place up, and one start answers every visitor", async () => {
    const c = await idle({ on: false });
    expect(await Promise.all([c.wake("padel"), c.wake("padel"), c.wake("padel")])).toEqual([true, true, true]);
    expect(c.status("padel")).toMatchObject({ state: "running" });
  });

  // origin/main left `asleep` set when a wake failed, so the next visit tried again.
  it("tries again on the next visit after a wake that failed for a passing reason", async () => {
    const down = { on: false };
    const c = await idle(down);
    down.on = true;
    expect(await c.wake("padel")).toBe(false);
    down.on = false;
    expect(routeTable([c.status("padel")], { mode: "domain", domain: "sites.test" }).size).toBe(1);
    expect(await c.wake("padel")).toBe(true);
  });
});

describe("calls fired together", () => {
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it("never takes more than the limits, and leaves no orphan or half-done project (random schedules)", async () => {
    const sources = { node: folder("node", NODE), site: folder("site", SITE) };
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = random(seed);
      const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
      const fake = fakeDocker(() => Math.floor(rnd() * 4));
      let healthy = 0.9;
      const c = controllerFor(fake.docker, { root: path.join(tmp, `h${seed}`), maxProjects: 3, maxPerUser: 2, maxSites: 3, maxSitesPerUser: 2, ownerOf: (k) => k[0]!, idleStopMs: 50_000, probe: () => Promise.resolve(rnd() < healthy) });
      const names = ["a1", "a2", "a3", "b1", "b2", "b3"];
      const broken: string[] = [];
      const within = () => {
        const { containers, sites, projects } = c.capacity();
        if (containers.used > 3 || sites.used > 3) broken.push(`seed ${seed}: total ${containers.used}/${sites.used}`);
        for (const owner of ["a", "b"]) {
          const own = projects.filter((p) => p.project.startsWith(owner));
          if (own.reduce((n, p) => n + p.containers, 0) > 2 || own.reduce((n, p) => n + p.sites, 0) > 2) broken.push(`seed ${seed}: owner ${owner}`);
        }
        // A project whose new version is a static site gives its place up while its old container is still being removed.
        const live = new Set([...fake.up].map((n) => n.replace(/^orq-host-(.*)-v\d+$/, "$1")).filter((n) => c.status(n).current?.kind !== "files"));
        if (live.size > 3) broken.push(`seed ${seed}: ${live.size} projects have containers`);
      };
      fake.state.onCall = within;
      const calls: Promise<unknown>[] = [];
      const fire = (work: Promise<unknown>) => calls.push(work.catch((e: unknown) => { if (!(e instanceof HostingError)) broken.push(`seed ${seed}: ${String(e)}`); }));
      let ticking = false;
      let purging = 0;
      for (let step = 0; step < 150; step++) {
        const p = pick(names);
        const op = pick(["deploy", "deploy", "deploy", "start", "start", "stop", "restart", "rollback", "wake", "wake", "tick", "tick", "crash", "later", "purge"] as const);
        if (op === "deploy") { const kind = pick(["node", "node", "site"] as const); fire(c.deploy(p, sources[kind], kind === "node" ? nodePlan : sitePlan)); }
        else if (op === "start") fire(c.start(p));
        else if (op === "stop") fire(c.stop(p));
        else if (op === "restart") fire(c.restart(p));
        else if (op === "rollback") fire(c.rollback(p));
        else if (op === "wake") fire(c.wake(p));
        else if (op === "tick" && !ticking && !purging) { ticking = true; fire(c.tick().finally(() => (ticking = false))); }
        else if (op === "crash" && fake.up.size) fake.dead.add(pick([...fake.up]));
        else if (op === "later") now += pick([3_000, 61_000]);
        // Not while a tick is under way: that is the defect pinned below.
        else if (op === "purge" && !ticking && rnd() < 0.3) { purging++; fire(c.purge(p).finally(() => purging--)); }
        healthy = rnd() < 0.1 ? 0.2 : 0.9;
        within();
        for (let i = Math.floor(rnd() * 5); i > 0; i--) await new Promise<void>((r) => setImmediate(r));
      }
      await Promise.all(calls);
      healthy = 1;
      fake.dead.clear();
      now += 100;
      await c.tick();
      within();
      const kept = new Set<string>();
      for (const name of names) {
        const s = c.status(name);
        if (s.current?.kind === "container") kept.add(`orq-host-${name}-v${s.current.version}`);
        if (["queued", "building", "updating"].includes(s.state)) broken.push(`seed ${seed}: ${name} is left ${s.state}`);
        if (s.state === "running" && !s.current) broken.push(`seed ${seed}: ${name} runs nothing`);
        if (s.state === "stopped" && s.current) broken.push(`seed ${seed}: ${name} is stopped with a version`);
      }
      const orphans = [...fake.up].filter((n) => !kept.has(n));
      if (orphans.length) broken.push(`seed ${seed}: orphans ${orphans.join(",")}`);
      expect(broken.slice(0, 5)).toEqual([]);
    }
  }, 120_000);
});

describe("removing a project while the watcher is busy with another", () => {
  // tick() walks a copy of the entries, so it can still act on one that purge has removed meanwhile.
  it("does not start a removed project's container again", async () => {
    const fake = fakeDocker(() => 0);
    let hold: Promise<void> | null = null;
    const c = controllerFor(fake.docker, { probe: async () => (await hold, true) });
    await c.deploy("one", folder("one", NODE), nodePlan);
    await c.deploy("two", folder("two", NODE), nodePlan);
    for (const name of fake.up) fake.dead.add(name);
    await c.tick();
    now += 5_000;
    let release = (): void => undefined;
    hold = new Promise<void>((r) => (release = r));
    const watching = c.tick();
    await c.purge("two");
    release();
    await watching;
    expect([...fake.up]).toEqual(["orq-host-one-v1"]);
  });
});

describe("what the database and the app are told", () => {
  // The checks of hosting_capacity_report, with the migration's own patterns.
  const sql = fs.readFileSync(path.resolve(__dirname, "../../../../supabase/migrations/20261231100000_hosting_overview.sql"), "utf8");
  const whole = new RegExp(/whole constant text := '([^']+)'/.exec(sql)![1]!);
  const owner = new RegExp(/o\.key !~ '([^']+)'/.exec(sql)![1]!);
  const held = new RegExp(/\(h #>> '\{\}'\) !~ '([^']+)'/.exec(sql)![1]!);

  it("sends a capacity report that the database accepts, also for a shared app's long id", async () => {
    const w = world();
    const APP = "30000000-0000-4000-8000-000000000002-0123456789abcdef";
    await w.ask(w.service, A, APP, "deploy", NODE);
    await w.ask(w.service, B, "site", "deploy", SITE);
    await w.service.publishCapacity();
    const c = w.capacities.at(-1)!;
    for (const k of [c.containers, c.sites]) for (const v of [k.used, k.max, k.perUser]) expect(String(v)).toMatch(whole);
    for (const [key, v] of Object.entries(c.owners)) {
      expect(key).toMatch(owner);
      expect(`${v.containers} ${v.sites}`.split(" ").every((x) => whole.test(x))).toBe(true);
    }
    expect(c.held).toEqual([`${A}/${APP}`, `${B}/site`]);
    for (const h of c.held) expect(h).toMatch(held);
    expect(c.owners).toEqual({ [A]: { containers: 1, sites: 0 }, [B]: { containers: 0, sites: 1 } });
  });

  // hosting_overview answers confirmed=false for what is not in `held`, and the page then says the server does not confirm it.
  it("holds a project the worker knows although no version of it has worked yet", async () => {
    const w = world({ probe: () => Promise.resolve(false) });
    expect((await w.ask(w.service, A, "a1", "deploy", NODE)).status).toBe("failed");
    await w.service.publishCapacity();
    expect(w.capacities.at(-1)!.held).toContain(`${A}/a1`);
  });
});
