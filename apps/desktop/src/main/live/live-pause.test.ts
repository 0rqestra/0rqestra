import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Clock, computer, settle, SimServer, tmpRoot } from "./live-sim.fixture";

const root = tmpRoot();
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

// What this proves, and what it does not: in a simulator with two computers, the Live view's list (view().tree) does not show a new file while
// paused and shows it after one catch-up. It does not check the files in the live copy (the sync engine is not paused), and a real pause between
// two people has not been tried.
describe("the Live view's list while incoming is paused", () => {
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
