import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LiveFeed } from "./live-feed";
import { Clock, SimServer, tmpRoot } from "./live-sim.fixture";

const root = tmpRoot();
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

// Changes that a teammate makes while this computer is in the middle of a read.
describe("the change feed misses nothing that changes while it reads", () => {
  it("a change between the first file list and the version it stands for is shown", async () => {
    const server = new SimServer(new Clock());
    const writer = server.backend("writer");
    const first = await writer.putOp("a.ts", Buffer.from("one"), null, "op1");
    const backend = server.backend("reader");
    const list = backend.list.bind(backend);
    let second = "";
    backend.list = async () => {
      const files = await list();
      if (!second) second = (await writer.putOp("a.ts", Buffer.from("two"), first.sha256, "op2")).sha256;
      return files;
    };
    const feed = new LiveFeed({ backend, dir: path.join(root, "first") });
    await feed.refresh();
    await feed.refresh();
    expect(feed.tree().map((e) => e.sha)).toEqual([second]);
  });

  it("a signal that comes during a read gives one more read", async () => {
    const server = new SimServer(new Clock());
    const writer = server.backend("writer");
    const backend = server.backend("reader");
    const feed = new LiveFeed({ backend, dir: path.join(root, "during") });
    await feed.refresh();
    const changes = backend.changes.bind(backend);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    // The server has answered, but the answer is still on its way.
    backend.changes = async (...args) => { const page = await changes(...args); await gate; return page; };
    const running = feed.refresh();
    await writer.putOp("late.ts", Buffer.from("late"), null, "op");
    const signals = [feed.refresh(), feed.refresh(), feed.refresh()];
    const reads = feed.reads;
    release();
    await Promise.all([running, ...signals]);
    expect(feed.tree().map((e) => e.path)).toEqual(["late.ts"]);
    expect(feed.reads).toBe(reads + 1);
  });
});
