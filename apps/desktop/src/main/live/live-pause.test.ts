import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Clock, computer, settle, SimServer, tmpRoot } from "./live-sim.fixture";
import { LiveFeed } from "./live-feed";

const root = tmpRoot();
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

// What these tests prove, and what they do not. In a simulator, while paused: the Live view's list (view().tree) does not show new files, a feed
// response that arrives after the pause starts is thrown away, and the preview copy (previewCopy) keeps its files, including when the pause starts
// during a download. All of it is read again after one catch-up. They do not cover the sync engine (WorkspaceSyncController), which is not paused and
// keeps writing teammates' files into the live copy, and a real pause between two people has not been tried.
describe("the live copy while incoming is paused", () => {
  it("discards a feed response that arrives after pausing and reads it on catch-up", async () => {
    const server = new SimServer(new Clock());
    const backend = server.backend("reader");
    let paused = false;
    const feed = new LiveFeed({ backend, dir: path.join(root, "late-feed"), paused: () => paused });
    await feed.refresh();
    await server.backend("writer").putOp("map/late.ts", Buffer.from("late"), null, "late");
    const changes = backend.changes.bind(backend);
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const started = new Promise<void>(r => { entered = r; });
    backend.changes = async (...args) => { const page = await changes(...args); entered(); await gate; return page; };
    const pending = feed.refresh();
    await started;
    paused = true;
    release();
    await pending;
    expect(feed.tree()).toEqual([]);
    paused = false;
    await feed.refresh();
    expect(feed.tree().map(e => e.path)).toEqual(["map/late.ts"]);
  });

  it("keeps preview files frozen while paused and refreshes only after catch-up", async () => {
    const server = new SimServer(new Clock());
    server.mode = "watch";
    let paused = false;
    const b = computer(path.join(root, "preview"), server, "reader", { builder: false, paused: () => paused });
    const backend = server.backend("writer");
    const old = await backend.putOp("map/demo.ts", Buffer.from("before"), null, "before");
    await b.service.view("p");
    const folder = await b.service.previewCopy("p");
    paused = true;
    await backend.putOp("map/demo.ts", Buffer.from("after"), old.sha256, "after");
    await settle();
    expect(await b.service.previewCopy("p")).toBe(folder);
    expect(fs.readFileSync(path.join(folder, "map/demo.ts"), "utf8")).toBe("before");
    const fresh = computer(path.join(root, "no-preview"), server, "fresh", { builder: false, paused: () => paused });
    await fresh.service.view("p");
    await expect(fresh.service.previewCopy("p")).rejects.toThrow(/paused/i);
    paused = false;
    await b.service.catchUp("p");
    await b.service.previewCopy("p");
    expect(fs.readFileSync(path.join(folder, "map/demo.ts"), "utf8")).toBe("after");
  });

  it("does not write a downloaded preview file when pause starts during its request", async () => {
    const server = new SimServer(new Clock());
    server.mode = "watch";
    const backend = server.backend("reader");
    const makeBackend = server.backend.bind(server);
    server.backend = user => user === "reader" ? backend : makeBackend(user);
    let paused = false;
    const b = computer(path.join(root, "pending-preview"), server, "reader", { builder: false, paused: () => paused });
    const writer = server.backend("writer");
    const old = await writer.putOp("map/demo.ts", Buffer.from("before"), null, "pending-before");
    await b.service.view("p");
    const folder = await b.service.previewCopy("p");
    await writer.putOp("map/demo.ts", Buffer.from("after"), old.sha256, "pending-after");
    const read = backend.getVersion.bind(backend);
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const started = new Promise<void>(r => { entered = r; });
    backend.getVersion = async (...args) => { const result = await read(...args); entered(); await gate; return result; };
    const pending = b.service.previewCopy("p");
    const denied = expect(pending).rejects.toThrow(/paused/i);
    await started;
    paused = true;
    release();
    await denied;
    expect(fs.readFileSync(path.join(folder, "map/demo.ts"), "utf8")).toBe("before");
    paused = false;
    await b.service.previewCopy("p");
    expect(fs.readFileSync(path.join(folder, "map/demo.ts"), "utf8")).toBe("after");
  });

  it("stays as it was while paused, and one catch-up shows what changed meanwhile (including a Windows-style path)", async () => {
    const clock = new Clock();
    const server = new SimServer(clock);
    const dir = path.join(root, "pause");
    fs.mkdirSync(dir, { recursive: true });
    let paused = false;
    const a = computer(dir, server, "a", { builder: true });
    const b = computer(dir, server, "b", { builder: false, paused: () => paused });
    await a.service.setMode("p", "watch");
    await b.service.view("p");
    clock.t += 6000;

    a.write("map/before.ts", "export const a = 1;\n");
    await a.syncCycle();
    await settle();
    expect((await b.service.view("p")).tree.map((e) => e.path)).toContain("map/before.ts");

    paused = true;
    a.write("map/Kartor åäö/Ny karta.ts", "export const b = 2;\n");
    await a.syncCycle();
    await settle();
    const frozen = (await b.service.view("p")).tree.map((e) => e.path);
    expect(frozen).toContain("map/before.ts");
    expect(frozen.some((p) => p.includes("Ny karta"))).toBe(false);

    paused = false;
    await b.service.catchUp("p");
    expect((await b.service.view("p", { refresh: false })).tree.map((e) => e.path)).toContain("map/Kartor åäö/Ny karta.ts");
  });
});
