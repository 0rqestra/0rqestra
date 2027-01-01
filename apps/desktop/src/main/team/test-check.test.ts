import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blamedFiles, cleanupArgs, countResults, findSuites, installArgs, runTests, testArgs, type TestDocker, type TestResult } from "./test-check.js";

describe("findSuites", () => {
  it("runs Python tests from the folder with requirements.txt, and Node.js tests with a real test script", () => {
    const pkg: Record<string, string> = {
      "web/package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
      "tool/package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }),
    };
    const suites = findSuites(["padel/requirements.txt", "padel/app/main.py", "padel/tests/test_api.py", "padel/tests/test_admin.py", "web/package.json", "tool/package.json", "node_modules/x/test_a.py"], (p) => pkg[p] ?? null);
    expect(suites).toEqual([
      { kind: "python", root: "padel", files: ["padel/tests/test_api.py", "padel/tests/test_admin.py"] },
      { kind: "node", root: "web", files: ["web/package.json"] },
    ]);
  });

  it("without requirements.txt runs from the folder above tests/", () => {
    expect(findSuites(["api/main.py", "api/tests/test_main.py"], () => null)).toEqual([{ kind: "python", root: "api", files: ["api/tests/test_main.py"] }]);
  });
});

describe("the containers", () => {
  const suite = { kind: "python" as const, root: "padel", files: [] };
  it("runs the tests without network, without root and without this computer's environment", () => {
    const args = testArgs(suite, "/tmp/x", "n");
    expect(args).toEqual(expect.arrayContaining(["--network", "none", "--cap-drop", "ALL", "--user", "1000:1000"]));
    expect(args.join(" ")).not.toMatch(/KEY|TOKEN|SECRET/i);
    expect(args.filter((a) => a === "-v")).toHaveLength(1);
  });
  it("installs with the network the test environment adds, and nothing else from it", () => {
    const args = installArgs(suite, "/tmp/x", "n", ["--network", "host"]);
    expect(args).toEqual(expect.arrayContaining(["--network", "host", "--cap-drop", "ALL"]));
  });
});

describe("results", () => {
  it("counts pytest's summary", () => {
    expect(countResults("..F.\n1 failed, 13 passed, 2 warnings in 0.4s")).toEqual({ passed: 13, failed: 1 });
    expect(countResults("14 passed in 0.2s")).toEqual({ passed: 14, failed: 0 });
  });
  it("blames the written files the failing output names", () => {
    const result: TestResult = { state: "failed", note: "", suites: [{ kind: "python", root: "padel", files: [], state: "failed", passed: 1, failed: 1, note: "", output: 'File "/work/app/app/main.py", line 40\nFAILED tests/test_api.py::test_cancel' }] };
    expect(blamedFiles(result, ["padel/app/main.py", "padel/tests/test_api.py", "padel/README.md"])).toEqual(["padel/app/main.py", "padel/tests/test_api.py"]);
  });
  it("never says passed without Docker", async () => {
    const r = await runTests(null, "/nowhere", [{ kind: "python", root: "", files: ["test_a.py"] }]);
    expect(r.state).toBe("not_run");
    expect(r.note).toMatch(/Docker is not available/);
  });
});

describe("cleaning up the copy", () => {
  const realRemove = fs.rmSync;
  const suite = { kind: "node" as const, root: "", files: ["package.json"] };
  let workspace: string;
  let calls: string[][];

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "orq-cleanup-"));
    fs.writeFileSync(path.join(workspace, "package.json"), "{}");
    calls = [];
  });
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1] ?? "";
  const stepOf = (args: string[]) => after(args, "--name").split("-").pop();
  const copyOf = (args: string[]) => after(args, "-v").replace(/:\/work$/, "");
  // Every copy the containers were given, so a failed assertion leaves none behind.
  const copies = () => [...new Set(calls.map(copyOf))].filter(Boolean);
  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of [workspace, ...copies()]) realRemove(dir, { recursive: true, force: true });
  });
  // A Docker whose containers all succeed; `onCleanup` is what the cleanup container does.
  const docker = (onCleanup: () => void = () => undefined, testCode = 0): TestDocker => ({
    available: () => true,
    async run(args) {
      calls.push(args);
      const step = stepOf(args);
      if (step === "cleanup") onCleanup();
      return { code: step === "test" ? testCode : 0, out: "" };
    },
  });
  // Rootless Docker: this computer's user may not delete the folders the container made.
  const refuseWhile = (refused: () => boolean) => vi.spyOn(fs, "rmSync").mockImplementation((p, options) => {
    if (refused()) throw Object.assign(new Error(`EACCES, Permission denied: '${String(p)}'`), { code: "EACCES" });
    realRemove(p, options);
  });
  const steps = () => calls.map(stepOf);

  it("starts no extra container when the copy can be deleted", async () => {
    expect((await runTests(docker(), workspace, [suite])).state).toBe("passed");
    expect(steps()).toEqual(["install", "test"]);
    expect(copies().map((c) => fs.existsSync(c))).toEqual([false]);
  });

  it("has a locked container open files this computer's user may not delete, then deletes the copy", async () => {
    let refused = true;
    refuseWhile(() => refused);
    const r = await runTests(docker(() => { refused = false; }), workspace, [suite]);
    expect(r.state).toBe("passed");
    expect(steps()).toEqual(["install", "test", "cleanup"]);
    expect(copies().map((c) => fs.existsSync(c))).toEqual([false]);
  });

  it("keeps the tests' result when the copy cannot be deleted at all", async () => {
    refuseWhile(() => true);
    expect((await runTests(docker(), workspace, [suite])).state).toBe("passed");
    expect((await runTests(docker(() => { throw new Error("Docker stopped"); }, 1), workspace, [suite])).state).toBe("failed");
    expect(copies()).toHaveLength(2);
  });

  it("gives the cleanup container no network, no root and only the copy", () => {
    const args = cleanupArgs(suite, "/tmp/x", "n");
    expect(args).toEqual(expect.arrayContaining(["--network", "none", "--cap-drop", "ALL", "--user", "1000:1000", "/tmp/x:/work"]));
    expect(args.filter((a) => a === "-v")).toHaveLength(1);
    // Alpine's `chmod -R` stops at a folder the container's user does not own, and the copy's own folder is one.
    expect(args).not.toContain("-R");
  });
});
