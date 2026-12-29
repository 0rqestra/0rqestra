import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "../access/access-service.js";
import { AccessStore } from "../access/access-store.js";
import { EventQueue, type ChatEvent, type ChatRequest, type ProviderAdapter, type ProviderStatus } from "../providers/types.js";
import { parsePlan } from "./plan.js";
import { TeamRun, type TeamAgent, type TeamEvent } from "./runner.js";

// What a finished run offers in Review changes: every file of a task that passed can be applied, and is marked as reviewed
// when a reviewer approved it (the window ticks only those from the start). A real run and the real change ledger, with
// scripted answers. A file left out here is missing in the project folder, and in what is deployed from it.

let dir: string;
let ws: string;
let checkout: string;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-reviewed-")));
  ws = path.join(dir, "workspace");
  checkout = path.join(dir, "checkout");
  for (const d of [ws, checkout]) fs.mkdirSync(d);
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

const isReview = (p: string) => p.includes("Review another agent's work") || p.includes("The whole job");
const taskOf = (p: string) => /HANDOFF for task ([\w-]+)/.exec(p)?.[1] ?? "?";
const file = (name: string, content: string) => `<orqestra-file path="${name}">\n${content}\n</orqestra-file>`;
const agent = (id: string, role: string): TeamAgent => ({ id, name: id, role, priority: 1, tool: "claude", model: null, effort: null, agentKey: id });
const task = (id: string, deliverables: string[], dependsOn: string[] = []) => ({ id, title: `Task ${id}`, role: "Developer", goal: `Deliver ${deliverables.join(", ")}.`, dependsOn, deliverables });

async function run(tasks: ReturnType<typeof task>[], answer: (id: string, prompt: string) => string, approves: (prompt: string) => boolean, mode: "solo" | "team") {
  const store = new AccessStore(path.join(dir, "data"));
  const access = new AccessService(store, () => ws, () => {}, () => null, { checkoutFor: () => checkout, branchOf: async () => "main" });
  store.setFolderWrite("p1", store.addFolder("p1", checkout).folders[0]!.id, true);
  for (const id of ["dev1", "dev2"]) store.setAgent("p1", id, { write: true });
  const claude: ProviderAdapter = {
    id: "claude",
    status: async () => ({ provider: "claude", name: "claude", installed: true, version: "1", signedIn: true, plan: "pro", subscription: true, models: [], limits: [], problem: null }) as ProviderStatus,
    chat: (request: ChatRequest) => {
      const queue = new EventQueue<ChatEvent>();
      const text = isReview(request.text) ? `<orqestra-review>{"approved": ${approves(request.text)}, "problems": ${approves(request.text) ? "[]" : '["Broken page"]'}}</orqestra-review>` : `Done.\n${answer(taskOf(request.text), request.text)}`;
      setTimeout(() => { queue.push({ type: "completed", text, usage: null, limits: [] }); queue.end(); }, 1);
      return { events: queue, stop: () => queue.end() };
    },
  };
  const computer = { describe: () => null, folders: () => [], delivered: (id: string, key: string | undefined, name: string, paths: string[]) => access.recordFiles("p1", "r1", id, key, name, paths) };
  const team = new TeamRun({ plan: parsePlan({ goal: "A duel", tasks }, ["Developer", "Reviewer"]), agents: [agent("dev1", "Developer"), agent("dev2", "Developer"), agent("rev", "Reviewer")], adapters: { claude } as never, workspace: ws, cwd: ws, mode, computer: computer as never, emit: (e: TeamEvent) => access.runEvent("p1", "r1", e as never) });
  await team.start();
  const review = await access.reviewRun("p1", "r1");
  return { team, files: Object.fromEntries(review.files.map((f) => [f.path, `${f.status}, ${f.verification.state}`])) };
}

describe("the files a finished run offers", () => {
  it("one review of the whole job marks the files of every task as reviewed, not only the last task's", async () => {
    const r = await run([task("t1", ["match.js"]), task("t2", ["server.js", "match.test.js"], ["t1"])],
      (id) => (id === "t1" ? file("match.js", "exports.startMatch = () => 1;") : `${file("server.js", "require('./match.js').startMatch();")}\n${file("match.test.js", "require('./match.js');")}`), () => true, "solo");
    expect([r.team.statusOf("t1"), r.team.statusOf("t2")]).toEqual(["done", "done"]);
    expect(r.files).toEqual({ "match.js": "ready, reviewed", "match.test.js": "ready, reviewed", "server.js": "ready, reviewed" });
  });

  it("a version put back after an attempt that did not pass can still be applied, as reviewed", async () => {
    fs.writeFileSync(path.join(ws, "index.html"), "<h1>Shop</h1>");
    fs.writeFileSync(path.join(checkout, "index.html"), "<h1>Shop</h1>");
    // The attempt to connect cart.js changes both files and is rejected, so the approved cart.js is put back.
    const r = await run([task("t1", ["cart.js"])], (_id, p) => (p.includes("nothing in the product uses") || p.includes("Broken page")
      ? `${file("cart.js", "function cart() { return 2; }")}\n${file("index.html", '<script src="cart.js"></script>broken')}` : file("cart.js", "function cart() { return 1; }")), (p) => !p.includes("broken"), "team");
    expect(r.team.statusOf("t1")).toBe("done");
    expect(fs.readFileSync(path.join(ws, "cart.js"), "utf8")).toContain("return 1");
    // index.html was only lent to the task for the connection: it is put back, and nothing offers to apply it.
    expect(r.files["cart.js"]).toBe("ready, reviewed");
    expect(r.files["index.html"]).not.toContain("ready");
  });

  it("a start file put back after a rejected connection is not offered as reviewed", async () => {
    fs.writeFileSync(path.join(ws, "index.html"), "<h1>Shop</h1>");
    // The person has a newer index.html in the project folder than the team's copy.
    fs.writeFileSync(path.join(checkout, "index.html"), "<h1>My own shop</h1>");
    const r = await run([task("t1", ["cart.js"])], (_id, p) => (p.includes("nothing in the product uses") || p.includes("Broken page")
      ? `${file("cart.js", "function cart() { return 2; }")}\n${file("index.html", '<script src="cart.js"></script>broken')}` : file("cart.js", "function cart() { return 1; }")), (p) => !p.includes("broken"), "team");
    expect(r.files["cart.js"]).toBe("ready, reviewed");
    expect(r.files["index.html"]).not.toContain("ready");
  });
});
