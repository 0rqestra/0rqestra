import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitRunner } from "../access/git";
import { Clock, computer, settle, SimServer, tmpRoot } from "./live-sim.fixture";

// Not a check: with LIVE_SHOTS_OUT set it writes what two simulated people see (Edwin builds, Anna looks) to a
// JSON file, which scripts/live-view-shots.cjs turns into screenshots of the real live view. Skipped otherwise.
const out = process.env.LIVE_SHOTS_OUT;

describe.skipIf(!out)("screenshot data", () => {
  it("Edwin builds, Anna looks and sends ideas", { timeout: 60_000 }, async () => {
    const root = tmpRoot();
    const clock = new Clock();
    const server = new SimServer(clock);
    const git = gitRunner(path.join(root, "no-hooks"));
    const edwin = computer(root, server, "Edwin", { builder: true, git, builderName: "Edwin" });
    const anna = computer(root, server, "Anna", { builder: false, git, builderName: "Edwin" });
    const sh = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" });
    const remote = path.join(root, "remote.git");
    execFileSync("git", ["init", "--bare", "-q", remote]);
    sh(edwin.workDir!, "init", "-q", "-b", "main");
    sh(edwin.workDir!, "config", "user.email", "e@example.test");
    sh(edwin.workDir!, "config", "user.name", "Edwin");
    edwin.write("server/index.js", "const express = require('express');\nconst app = express();\n\napp.get('/', (req, res) => res.send('Hello'));\n\napp.listen(3000);\n");
    edwin.write("ui/page.js", "export function Page() {\n  return '<h1>Home</h1>';\n}\n");
    edwin.write("ui/old.js", "// to be removed\n");
    edwin.write("README.md", "# Demo app\n");
    sh(edwin.workDir!, "add", "-A");
    sh(edwin.workDir!, "commit", "-q", "-m", "start");
    sh(edwin.workDir!, "remote", "add", "origin", remote);
    sh(edwin.workDir!, "push", "-q", "-u", "origin", "main");

    await edwin.service.setMode("p", "collaborate");
    await edwin.syncCycle();
    await settle();
    await anna.service.view("p");
    await anna.service.openFile("p", "server/index.js");
    anna.service.markSeen("p", "server/index.js");
    clock.t += 6000;

    // Edwin works: a change to the server, a new file, a removed file, and secrets he does not share.
    edwin.write("server/index.js", "const express = require('express');\nconst session = require('./auth');\nconst app = express();\n\napp.use(session());\napp.get('/', (req, res) => res.send('Hello, world'));\n\napp.listen(3000);\n");
    edwin.write("server/auth.js", "module.exports = () => (req, res, next) => next();\n");
    fs.rmSync(path.join(edwin.workDir!, "ui", "old.js"));
    edwin.write(".env", "SECRET_KEY=do-not-share-123456");
    edwin.write("notes/plan.md", "agents' notes");
    await edwin.syncCycle();
    await settle();

    await anna.service.addNote("p", { kind: "comment", path: "server/index.js", line: 5, body: "Should the session use a cookie?" });
    clock.t += 6000;
    await anna.service.addNote("p", { kind: "idea", path: "ui/page.js", body: "Add a dark mode toggle to the page" });
    server.reservations.push({ paths: ["server/index.js"], reserved_by_name: "Edwin", summary: "Build login" });
    clock.t += 6000;
    await anna.service.addNote("p", { kind: "idea", path: "server/index.js", body: "Rate limit the API to 60 requests a minute" });
    clock.t += 6000;
    await anna.service.addNote("p", { kind: "idea", body: "Make the first page say who is building" });
    clock.t += 20_000;
    await settle();

    const annaView = await anna.service.view("p");
    const annaFile = await anna.service.openFile("p", "server/index.js");
    const edwinView = await edwin.service.view("p");
    const publish = await edwin.service.publishPreview("p");
    expect(annaFile.diff?.added).toBeGreaterThan(0);
    fs.writeFileSync(out!, JSON.stringify({ annaView, annaFile, edwinView, publish }, null, 1));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
});
