import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCommand } from "./permissions.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Starts `node` (writes its pid, then sleeps) followed by `; true`, which makes a POSIX shell fork instead of replacing itself.
async function runTree(stop: "timeout" | "signal") {
  const pidFile = path.join(os.tmpdir(), `orqestra-run-pid-${process.pid}-${Date.now()}-${stop}`);
  const script = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 20000)`;
  const command = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}; true`;
  const readPid = () => { try { const n = Number(fs.readFileSync(pidFile, "utf8")); return Number.isInteger(n) && n > 0 ? n : 0; } catch { return 0; } };
  const abort = new AbortController();
  let pid = 0;
  try {
    const started = Date.now();
    const pending = runCommand(command, { cwd: os.tmpdir(), timeoutMs: stop === "timeout" ? 1500 : 60_000, signal: abort.signal });
    for (let i = 0; i < 50 && !pid; i++) { pid = readPid(); if (!pid) await sleep(100); }
    expect(pid).toBeGreaterThan(0);
    if (stop === "signal") abort.abort();
    // A command that is not really stopped only answers when it ends 20 s later; give up sooner so the cleanup below always runs.
    const r = await Promise.race([pending, sleep(8000).then(() => null)]);
    expect(r, "the command was not stopped").not.toBeNull();
    expect(r!.ended).toEqual(expect.stringContaining("Stopped"));
    expect(Date.now() - started).toBeLessThan(8000);
    for (let i = 0; i < 20 && alive(pid); i++) await sleep(100);
    expect(alive(pid)).toBe(false);
  } finally {
    // Whatever happened, leave no process and no file behind.
    abort.abort();
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    fs.rmSync(pidFile, { force: true });
  }
}

describe("runCommand stops the whole process tree", () => {
  it.skipIf(process.platform === "win32")("on timeout, not only the shell", () => runTree("timeout"), 15_000);
  it.skipIf(process.platform === "win32")("when the run is stopped, not only the shell", () => runTree("signal"), 15_000);
  it.skipIf(process.platform === "win32")("leaves a program run with fixed arguments (no shell) working", async () => {
    const r = await runCommand(process.execPath, { cwd: os.tmpdir(), timeoutMs: 10_000, signal: new AbortController().signal, args: ["-e", "console.log('ok')"] });
    expect(r).toMatchObject({ code: 0, ended: null });
    expect(r.output.trim()).toBe("ok");
  });
});
