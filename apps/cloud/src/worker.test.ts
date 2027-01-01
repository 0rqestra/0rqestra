import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OfferedModel } from "../../desktop/src/main/tool-engine/router";
import type { EngineMessage, ModelClient, ModelTurn, ToolCall, TurnRequest } from "../../desktop/src/main/tool-engine/standard";
import { execFile } from "./disk-quota";
import { dockerCli, type Docker } from "./docker";
import { fakeDocker } from "./fake-docker";
import { EgressProxy } from "./egress-proxy";
import { PreviewServer } from "./preview";
import { LocalProjectFiles, StorageCopyError } from "./project-files";
import { MemoryQueue } from "./queue";
import { CloudWorker, savedJournal } from "./worker";

// A whole cloud run with a scripted AI in place of a real model: no AI company is called and nothing costs money.
// Several agents work in one container, a test suite runs there, a question goes to the person, the result lands in
// the person's project with a preview, and a run whose worker disappears is resumed by another worker from its
// journal. With ORQ_CLOUD_DOCKER=1 the container is a real Docker container; otherwise a stand-in runs the commands
// on this machine (fake-docker.ts), so the worker's logic is tested everywhere and the isolation where Docker is.
const real = process.env.ORQ_CLOUD_DOCKER === "1";
// As in production (a worker that runs as root): the run's own disk and its firewall. ORQ_CLOUD_ROOT=1 with Docker.
const production = real && process.env.ORQ_CLOUD_ROOT === "1";
const ABLE = { tools: true, vision: true, pdf: true, reasoning: true };
const MODELS: OfferedModel[] = [
  { id: "claude-opus-x", abilities: ABLE, outputPrice: 75 },
  { id: "gpt-x", abilities: { ...ABLE, reasoning: false }, outputPrice: 10 },
  { id: "claude-haiku-x", abilities: ABLE, outputPrice: 4 },
];

let n = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `call_${++n}`, name, arguments: JSON.stringify(args) });
const turn = (calls: ToolCall[], text = ""): ModelTurn => ({ text, toolCalls: calls, finish: calls.length ? "tool_calls" : "stop", usage: { inputTokens: 1000, outputTokens: 100, cachedInputTokens: 0, chargedMicros: 2000, estimated: false } });
const lastTool = (r: TurnRequest) => [...r.messages].reverse().find((m) => m.role === "tool") as Extract<EngineMessage, { role: "tool" }> | undefined;
const kindOf = (r: TurnRequest) => (r.system.includes("lead engineer") ? "lead" : r.system.includes("a reviewer") ? "reviewer" : "worker");

function scripted(script: Record<string, ((r: TurnRequest) => ModelTurn | Promise<ModelTurn>)[]>, seen: TurnRequest[] = []): ModelClient {
  const at: Record<string, number> = {};
  return {
    name: "fake",
    async turn(r) {
      seen.push({ ...r, messages: [...r.messages] });
      const key = kindOf(r) === "worker" ? r.metadata.agent ?? "worker" : kindOf(r);
      const steps = script[key] ?? script[kindOf(r)] ?? [];
      const i = at[key] ?? 0;
      at[key] = i + 1;
      const step = steps[i];
      if (!step) return turn([call("finish", { status: "done", summary: `${key} done` })]);
      return step(r);
    },
  };
}

// Cloud workers run on Linux; the stand-in for Docker runs the commands on this machine, so only Linux matches.
describe.skipIf(process.platform !== "linux")(`the cloud worker (${real ? "real Docker" : "stand-in for Docker"}, scripted AI)`, () => {
  const proxy = new EgressProxy();
  const previews = new PreviewServer();
  let root: string;
  let port = 0;
  let previewPort = 0;
  const USER = "00000000-0000-4000-8000-0000000000aa";

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-cloud-worker-"));
    port = (await proxy.listen("0.0.0.0")).port;
    previewPort = await previews.listen();
  });
  afterAll(async () => {
    await proxy.close();
    await previews.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const setup = (queue: MemoryQueue, client: () => ModelClient, id: string) => {
    const files = new LocalProjectFiles(path.join(root, "store"));
    const workRoot = path.join(root, `work-${id}`);
    const docker: Docker = real ? dockerCli() : fakeDocker((c) => path.join(workRoot, c.replace(/^orq-run-/, ""), "work"));
    const worker = new CloudWorker({ id, queue, files, docker, egress: { proxy, port }, workRoot, client, models: async () => MODELS, previews, heartbeatMs: 200, approvalPollMs: 50, approvalWaitMs: 20_000,
      ...(process.env.ORQ_CLOUD_RUNTIME ? { runtime: process.env.ORQ_CLOUD_RUNTIME } : {}),
      ...(production ? { diskQuota: true, firewall: (a: string[]) => execFile("iptables", a) } : {}) });
    return { worker, files };
  };
  const project = (p: string) => path.join(root, "store", "users", USER, "projects", p);

  it("builds an app with several agents in one container, asks the person, tests it, and saves the result with a preview", async () => {
    fs.mkdirSync(project("app"), { recursive: true });
    fs.writeFileSync(path.join(project("app"), "README.md"), "# App\n");
    const queue = new MemoryQueue();
    const runId = queue.add({ user_id: USER, project_id: "app", goal: "Build a sum module with tests and a page, using parallel agents", budget_micros: 500_000 });
    const seen: TurnRequest[] = [];
    const client = scripted({
      lead: [
        () => turn([call("write_file", { path: "package.json", content: JSON.stringify({ name: "app", scripts: { test: "node --test" } }) })]),
        () => turn([
          call("delegate", { title: "API", instructions: "Write src/api/sum.js and its test.", role: "Builder", areas: ["src/api"], need: "strong" }),
          call("delegate", { title: "Page", instructions: "Write web/index.html.", role: "Designer", areas: ["web"], need: "light" }),
        ]),
        () => turn([call("wait_for_agents", {})]),
        () => turn([call("run_command", { command: "node -e \"require('fs').writeFileSync('where.txt', process.getuid() + ' ' + require('os').hostname())\"" })]),
        () => turn([call("install_dependencies", { command: "npm install left-pad", reason: "padding" })]),
        () => turn([call("run_tests", {})]),
        (r) => turn([call("finish", { status: "done", summary: `Done. Tests: ${lastTool(r)!.content.split("\n")[0]}` })]),
      ],
      "Builder 1": [
        () => turn([call("write_file", { path: "src/api/sum.js", content: "module.exports = (a, b) => a + b;\n" })]),
        () => turn([call("write_file", { path: "src/api/sum.test.js", content: "const test = require('node:test');\nconst assert = require('node:assert');\nconst sum = require('./sum');\ntest('sum', () => assert.strictEqual(sum(2, 3), 5));\n" })]),
        () => turn([call("finish", { status: "done", summary: "Sum and test written." })]),
      ],
      "Designer 2": [
        () => turn([call("write_file", { path: "web/index.html", content: "<!doctype html><title>Sum</title><h1>Sum</h1>\n" })]),
        () => turn([call("finish", { status: "done", summary: "Page written." })]),
      ],
    }, seen);
    // The person says no to the install from the app.
    const person = setInterval(() => { for (const [id, a] of queue.approvals) if (a.answer === null) queue.personAnswers(id, false); }, 30);
    const { worker } = setup(queue, () => client, "w1");
    const out = (await worker.runOnce())!;
    clearInterval(person);

    expect(out.status).toBe("done");
    expect(out.summary).toMatch(/^Done\. Tests: .*passed/i);
    expect(out.published!.written).toEqual(["package.json", "src/api/sum.js", "src/api/sum.test.js", "web/index.html", "where.txt"]);
    expect(out.published!.deleted).toEqual([]);
    // The command ran in the container: an ordinary user, another machine.
    const [uid, host] = fs.readFileSync(path.join(project("app"), "where.txt"), "utf8").split(" ");
    if (real) {
      expect(uid).not.toBe("0");
      expect(host).not.toBe(os.hostname());
    }
    expect(fs.readFileSync(path.join(project("app"), "README.md"), "utf8")).toBe("# App\n");
    // The install was asked, refused by the person, and not done.
    const asked = [...queue.approvals.values()].filter((a) => a.run === runId);
    expect(asked.map((a) => [a.request.kind, a.request.detail, a.answer])).toEqual([["install", "npm install left-pad", false]]);
    expect(fs.existsSync(path.join(project("app"), "node_modules"))).toBe(false);
    // The person could follow the agents.
    const agents = queue.events.filter((e) => e.run === runId && e.kind === "agent").map((e) => (e.data as { name: string }).name);
    expect(new Set(agents)).toEqual(new Set(["Lead", "Builder 1", "Designer 2"]));
    expect(queue.runs.get(runId)).toMatchObject({ status: "done" });
    const result = queue.runs.get(runId)!.result as { usage: { totals: { chargedMicros: number } }; measured: Record<string, number> };
    expect(result.usage.totals.chargedMicros).toBe(12 * 2000);
    // What the cost line is made of (cloud_run_finish): CPU used, memory and disk held for the run's time, network.
    expect(result.measured).toMatchObject({ cpu_seconds: expect.any(Number), memory_gb_seconds: expect.any(Number), storage_gb_hours: expect.any(Number), network_bytes: expect.any(Number) });
    expect(result.measured.wall_seconds).toBeGreaterThanOrEqual(0);
    // The preview shows the page, and nothing outside it.
    const page = out.previews.find((p) => p.kind === "web")!;
    const res = await fetch(`http://127.0.0.1:${previewPort}/p/${page.token}/${page.entry}`);
    expect(await res.text()).toContain("<h1>Sum</h1>");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect((await fetch(`http://127.0.0.1:${previewPort}/p/${page.token}/../../store/users`)).status).toBe(404);
    // Nothing of the run is left on the worker.
    if (!real) return;
    const docker = dockerCli();
    const left = await docker.run(["ps", "-a", "--filter", `label=dev.orqestra.run=${runId}`, "--format", "{{.Names}}"]);
    expect(left.stdout.trim()).toBe("");
    const nets = await docker.run(["network", "ls", "--filter", `label=dev.orqestra.run=${runId}`, "--format", "{{.Name}}"]);
    expect(nets.stdout.trim()).toBe("");
  }, 180_000);

  it("says which file it could not read instead of working without it", async () => {
    const queue = new MemoryQueue();
    const runId = queue.add({ user_id: USER, project_id: "unreadable", goal: "Anything", budget_micros: 100_000 });
    const files = new LocalProjectFiles(path.join(root, "store"));
    files.pull = () => Promise.reject(new StorageCopyError("data.json could not be read, so nothing was copied."));
    const workRoot = path.join(root, "work-unreadable");
    const worker = new CloudWorker({ id: "w-unreadable", queue, files, docker: fakeDocker((c) => path.join(workRoot, c, "work")),
      egress: { proxy, port }, workRoot, client: () => scripted({}), models: async () => [], heartbeatMs: 60_000 });
    expect(await worker.runOnce()).toMatchObject({ runId, status: "failed", summary: "The run could not start: data.json could not be read, so nothing was copied." });
    expect(queue.runs.get(runId)).toMatchObject({ status: "failed" });
    expect(fs.existsSync(path.join(workRoot, runId))).toBe(false);
  });

  it("calls a run stopped by the person just as it started a stop, not a failure", async () => {
    fs.mkdirSync(project("early-stop"), { recursive: true });
    const queue = new MemoryQueue();
    const runId = queue.add({ user_id: USER, project_id: "early-stop", goal: "Anything", budget_micros: 100_000 });
    const files = new LocalProjectFiles(path.join(root, "store"));
    const workRoot = path.join(root, "work-early");
    const worker = new CloudWorker({ id: "w-early", queue, files, docker: fakeDocker((c) => path.join(workRoot, c.replace(/^orq-run-/, ""), "work")),
      egress: { proxy, port }, workRoot, client: () => scripted({}), heartbeatMs: 60_000,
      // The person presses Stop; the gateway then refuses the run's token, so the models cannot be listed.
      models: async () => {
        queue.runs.get(runId)!.stop = true;
        throw new Error("The gateway did not list models (401).");
      } });
    const out = await worker.runOnce();
    expect(out).toMatchObject({ runId, status: "stopped", summary: "Stopped by you before the work started." });
  });

  it("keeps the journal in order when agents save at the same moment and an early save is slow", async () => {
    fs.mkdirSync(project("order"), { recursive: true });
    const queue = new MemoryQueue();
    const runId = queue.add({ user_id: USER, project_id: "order", goal: "Write three files", budget_micros: 500_000 });
    // Two agents work at the same time, so their saves come at the same moment.
    const { worker, files } = setup(queue, () => scripted({
      lead: [
        () => turn([
          call("delegate", { title: "A", instructions: "Write a files.", role: "Builder", areas: ["a"], need: "light" }),
          call("delegate", { title: "B", instructions: "Write b files.", role: "Designer", areas: ["b"], need: "light" }),
        ]),
        () => turn([call("wait_for_agents", {})]),
        () => turn([call("finish", { status: "done", summary: "All written." })]),
      ],
      "Builder 1": [
        () => turn([call("write_file", { path: "a/1.txt", content: "a1" })]),
        () => turn([call("write_file", { path: "a/2.txt", content: "a2" })]),
        () => turn([call("finish", { status: "done", summary: "a done" })]),
      ],
      "Designer 2": [
        () => turn([call("write_file", { path: "b/1.txt", content: "b1" })]),
        () => turn([call("write_file", { path: "b/2.txt", content: "b2" })]),
        () => turn([call("finish", { status: "done", summary: "b done" })]),
      ],
    }), "w-order");
    // The first checkpoint is slow (as a storage upload can be); the ones after it are quick.
    let open = 0;
    let most = 0;
    let calls = 0;
    const checkpoint = files.checkpoint.bind(files);
    files.checkpoint = async (...a: Parameters<typeof files.checkpoint>) => {
      open++;
      most = Math.max(most, open);
      // The first save after the agents started is slow.
      if (++calls === 2) await new Promise((r) => setTimeout(r, 400));
      try {
        return await checkpoint(...a);
      } finally {
        open--;
      }
    };
    const saved: string[] = [];
    const save = queue.save.bind(queue);
    queue.save = async (run, w, j) => {
      saved.push(JSON.stringify(j));
      return save(run, w, j);
    };
    const done = await worker.runOnce();
    expect(done!.status).toBe("done");
    expect(most).toBe(1);
    expect(calls).toBeGreaterThan(1);
    // Each journal saved is at least as far along as the one before, and the last one saved is the one kept.
    const sizes = saved.map((j) => j.length);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(JSON.stringify(queue.runs.get(runId)!.journal)).toBe(saved.at(-1));
  });

  it("resumes a run on another worker when its worker disappears, from the journal and the checkpoint, without doing work twice", async () => {
    fs.mkdirSync(project("resume"), { recursive: true });
    const queue = new MemoryQueue();
    const runId = queue.add({ user_id: USER, project_id: "resume", goal: "Write a.txt then b.txt", budget_micros: 500_000 });
    let stolen: Awaited<ReturnType<MemoryQueue["claim"]>> = null;
    const first = scripted({ lead: [
      () => turn([call("write_file", { path: "a.txt", content: "a" })]),
      () => turn([call("run_command", { command: "echo once >> log.txt" })]),
      async () => {
        // The first worker's machine goes away: its lease runs out and another worker takes the run.
        queue.expireLease(runId);
        stolen = await queue.claim("w2", 120);
        return turn([call("write_file", { path: "late.txt", content: "from the lost worker" })]);
      },
    ] });
    const lost = await setup(queue, () => first, "w1").worker.runOnce();
    expect(lost!.summary).toBe("This worker lost the run.");
    expect(lost!.published).toBeNull();
    expect(stolen).toMatchObject({ id: runId, attempt: 2 });

    const seen: TurnRequest[] = [];
    const second = scripted({ lead: [
      () => turn([call("read_file", { path: "a.txt" })]),
      () => turn([call("write_file", { path: "b.txt", content: "b" })]),
      () => turn([call("finish", { status: "done", summary: "Both written." })]),
    ] }, seen);
    const done = await setup(queue, () => second, "w2").worker.runClaimed(stolen!);
    expect(done.resumed).toBe(true);
    expect(done.status).toBe("done");
    // The resumed lead saw its own earlier steps, and a.txt was there from the checkpoint.
    expect(seen[0]!.messages.filter((m) => m.role === "assistant").length).toBeGreaterThanOrEqual(2);
    expect(lastTool(seen[1]!)!.content).toContain("a");
    expect(fs.readFileSync(path.join(project("resume"), "a.txt"), "utf8")).toBe("a");
    expect(fs.readFileSync(path.join(project("resume"), "b.txt"), "utf8")).toBe("b");
    // The command's file is there only if the checkpoint the journal names holds it (the checkpoint is taken while
    // the next step may already run), and never twice.
    const log = path.join(project("resume"), "log.txt");
    if (fs.existsSync(log)) expect(fs.readFileSync(log, "utf8")).toBe("once\n");
    // What the lost worker did after it lost the run is not in the project: its later checkpoints are not the one
    // the journal in the queue names, so they are never resumed from.
    expect(fs.existsSync(path.join(project("resume"), "late.txt"))).toBe(false);
    expect(savedJournal(queue.runs.get(runId)!.journal)!.checkpoint).toMatch(/^[0-9a-f]{64}$/);
    expect(queue.runs.get(runId)).toMatchObject({ status: "done" });
  }, 180_000);
});
