import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderStatus } from "../providers/types.js";
import { isVerified } from "./mission.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

// A feature every task approved but no page uses (unused.ts, runner.ts connect): one task is sent back to connect it, and
// what is still not connected is said in the result. Scripted answers only.

let ws: string;
beforeEach(() => { ws = fs.mkdtempSync(path.join(os.tmpdir(), "orq-connect-")); });
afterEach(() => { fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const APPROVE = '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>';
const isReview = (p: string) => p.includes("Review another agent's work") || p.includes("The whole job");
const taskOf = (p: string) => /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
const file = (name: string, content: string) => `<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;
const asked = (p: string) => p.includes("nothing in the product uses");
const write = (rel: string, content: string) => { fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true }); fs.writeFileSync(path.join(ws, rel), content); };
const readWs = (rel: string) => fs.readFileSync(path.join(ws, rel), "utf8");

const agent = (id: string, role: string): TeamAgent => ({ id, name: id, role, priority: 1, tool: "claude", model: null, effort: null });
const task = (id: string, name: string, dependsOn: string[] = []) => ({ id, title: `Task ${id}`, role: "Developer", goal: `Deliver ${name}.`, dependsOn, deliverables: [name] });

async function run(tasks: ReturnType<typeof task>[], answer: (id: string, prompt: string) => string, more: Record<string, unknown> = {}, approves: (prompt: string) => boolean = () => true) {
  const work: { id: string; prompt: string }[] = [];
  const events: TeamEvent[] = [];
  const claude: ProviderAdapter = {
    id: "claude",
    status: async () => ({ provider: "claude", name: "claude", installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null }) as ProviderStatus,
    chat: (request: ChatRequest) => {
      const queue = new EventQueue<ChatEvent>();
      const review = isReview(request.text);
      if (!review) work.push({ id: taskOf(request.text), prompt: request.text });
      const text = review ? (approves(request.text) ? APPROVE : '<orqestra-review>{"approved": false, "problems": ["Broken page"]}</orqestra-review>') : `Done.\n${answer(taskOf(request.text), request.text)}`;
      setTimeout(() => { queue.push({ type: "completed", text, usage: null, limits: [] }); queue.end(); }, 1);
      return { events: queue, stop: () => queue.end() };
    },
  };
  const team = new TeamRun({ plan: parsePlan({ goal: "A shop", tasks }, ["Developer", "Reviewer"]), agents: [agent("dev1", "Developer"), agent("dev2", "Developer"), agent("rev", "Reviewer")], adapters: { claude } as never, workspace: ws, cwd: ws, emit: (e) => void events.push(e), ...more });
  await team.start();
  const finished = events.filter((e): e is Extract<TeamEvent, { type: "run-finished" }> => e.type === "run-finished").at(-1)!;
  const result = (id: string) => events.filter((e): e is Extract<TeamEvent, { type: "result" }> => e.type === "result" && e.result.taskId === id).at(-1)!.result;
  return { work, finished, result, status: (id: string) => team.statusOf(id), again: work.filter((w) => asked(w.prompt)).map((w) => w.id) };
}

const PAGE = "<h1>Shop</h1>";
const LINKED = '<h1>Shop</h1><script src="cart.js"></script>';
const CART = "function cart() { return 1; }";

describe("a feature nothing in the product uses", () => {
  it("goes back once to the task that made the page, which gets the feature's code, and is then connected", async () => {
    const r = await run([task("t1", "index.html"), task("t2", "cart.js")], (id, p) => (id === "t2" ? file("cart.js", CART) : file("index.html", asked(p) ? LINKED : PAGE)));
    expect(r.again).toEqual(["t1"]);
    expect(r.work.find((w) => asked(w.prompt))!.prompt).toContain(CART);
    expect(readWs("index.html")).toContain("cart.js");
    expect(r.finished.status).toBe("done");
    expect(r.finished.summary).not.toMatch(/Not connected/);
    expect(r.finished.integration?.state).not.toBe("blocked");
    // The result says the check ran and found nothing unused, so the chat may say the work is connected.
    expect(r.finished.connection).toMatchObject({ checked: true, unconnected: [] });
  });

  it("lets the feature's author change the existing page when no task in the plan has it", async () => {
    write("index.html", PAGE);
    const r = await run([task("t1", "cart.js")], (_id, p) => (asked(p) ? `${file("cart.js", CART)}\n${file("index.html", LINKED)}` : file("cart.js", CART)));
    expect(r.again).toEqual(["t1"]);
    expect(r.work.at(-1)!.prompt).toContain(PAGE);
    expect(readWs("index.html").trim()).toBe(LINKED);
    expect(r.finished).toMatchObject({ status: "done" });
    expect(r.finished.summary).toMatch(/may also change index\.html/);
    expect(r.finished.summary).not.toMatch(/Not connected/);
  });

  it("never claims the product uses the new files when it loads files by pattern", async () => {
    const r = await run([task("t1", "main.js"), task("t2", "cart.js")], (id) => (id === "t2" ? file("cart.js", CART) : file("main.js", "const parts = require.context('./', true, /\\.js$/);")));
    expect(r.again).toEqual([]);
    expect(r.finished.status).toBe("done");
    expect(r.finished.connection).toEqual({ checked: false, unconnected: [], entries: [] });
  });

  it("says so when it is still not connected, and never fails the finished work", async () => {
    const r = await run([task("t1", "index.html"), task("t2", "cart.js")], (id) => (id === "t2" ? file("cart.js", CART) : file("index.html", PAGE)));
    expect(r.again).toEqual(["t1"]);
    expect(r.finished.status).toBe("done");
    expect(r.finished.summary).toMatch(/Not connected to the product yet: cart\.js/);
    expect(r.finished.integration).toMatchObject({ state: "blocked", note: "1 new file is not connected to the product." });
    // The same in a form the chat can act on: what is still not used, and the start file that would use it.
    expect(r.finished.connection).toEqual({ checked: true, unconnected: ["cart.js"], entries: ["index.html"] });
    expect([r.status("t1"), r.status("t2")]).toEqual(["done", "done"]);
    // The feature is not shown as verified; the page is.
    expect([isVerified(r.result("t1")), isVerified(r.result("t2"))]).toEqual([true, false]);
  });

  it.each([["team", "done"], ["solo", "done"]])("keeps the approved version when the attempt to connect it goes wrong (%s)", async (mode) => {
    // From then on every attempt leaves out the page itself, so none passes the app's delivery check.
    let broken = false;
    const r = await run([task("t1", "index.html"), task("t2", "cart.js")], (id, p) => {
      broken ||= asked(p);
      return id === "t2" ? file("cart.js", CART) : broken ? "I could not." : file("index.html", PAGE);
    }, { mode });
    expect(broken).toBe(true);
    expect(r.finished.status).toBe("done");
    expect([r.status("t1"), r.status("t2")]).toEqual(["done", "done"]);
    expect(r.finished.summary).toMatch(/Not connected to the product yet: cart\.js/);
  });

  it("puts the earlier files back when the reviewer rejects the connected version", async () => {
    write("index.html", PAGE);
    const BROKEN = '<script src="cart.js"></script>broken';
    const r = await run([task("t1", "cart.js")], (_id, p) => (asked(p) || p.includes("Broken page") ? `${file("cart.js", CART)}\n${file("index.html", BROKEN)}` : file("cart.js", CART)), {}, (p) => !p.includes("broken"));
    expect(r.work.length).toBeGreaterThan(1);
    expect(readWs("index.html")).toBe(PAGE);
    expect(r.finished).toMatchObject({ status: "done", summary: expect.stringMatching(/Not connected/) });
    expect(r.status("t1")).toBe("done");
    expect(r.result("t1").verification.some((v) => v.state === "passed" && v.by === "reviewer")).toBe(true);
  });

  it("only says so near the request limit, and in a shared project when no task has the page", async () => {
    const near = await run([task("t1", "index.html"), task("t2", "cart.js")], (id) => (id === "t2" ? file("cart.js", CART) : file("index.html", PAGE)), { limits: { maxCalls: 5 } });
    expect(near.again).toEqual([]);
    expect(near.finished).toMatchObject({ status: "done", summary: expect.stringMatching(/Not connected/) });
    fs.rmSync(path.join(ws, "cart.js"));
    const shared = await run([task("t1", "cart.js")], () => file("cart.js", CART), { writeGuard: { authorize: async () => undefined } });
    expect(shared.again).toEqual([]);
    expect(shared.finished).toMatchObject({ status: "done", summary: expect.stringMatching(/Not connected/) });
  });

  it("works with one builder too, before the one review of the whole job", async () => {
    const r = await run([task("t1", "index.html"), task("t2", "cart.js")], (id, p) => (id === "t2" ? file("cart.js", CART) : file("index.html", asked(p) ? LINKED : PAGE)), { mode: "solo" });
    expect(r.again).toEqual(["t1"]);
    expect(readWs("index.html")).toContain("cart.js");
    expect(r.finished.status).toBe("done");
    expect([r.status("t1"), r.status("t2")]).toEqual(["done", "done"]);
  });

  it("asks nothing extra when everything is connected", async () => {
    const r = await run([task("t1", "index.html"), task("t2", "cart.js")], (id) => (id === "t2" ? file("cart.js", CART) : file("index.html", LINKED)));
    expect(r.again).toEqual([]);
    expect(r.work).toHaveLength(2);
    expect(r.finished.integration?.state).not.toBe("blocked");
  });
});
