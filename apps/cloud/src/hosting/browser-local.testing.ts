// For tests: the browser runner with a Chromium of this machine instead of the one in its container.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BROWSER_RUNNER, parseBrowserOutput, type BrowserInput, type BrowserResult } from "./browser-runner";

export const CHROME = [process.env.ORQESTRA_CHROME, "/opt/pw-browsers/chromium", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]
  .find((f) => f && process.platform === "linux" && fs.existsSync(f));

export function runLocally(input: BrowserInput): Promise<BrowserResult | null> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-browser-"));
  fs.writeFileSync(path.join(dir, "runner.js"), BROWSER_RUNNER);
  fs.writeFileSync(path.join(dir, "input.json"), JSON.stringify(input));
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(dir, "runner.js"), path.join(dir, "input.json")], { env: { ...process.env, CHROME: CHROME! }, timeout: 120_000 }, (error, stdout, stderr) => {
      fs.rmSync(dir, { recursive: true, force: true });
      const found = parseBrowserOutput(stdout);
      // Say why, as the worker does (browser-box.ts): a run that failed must not read as "there is no browser".
      if (found) resolve(found);
      else reject(new Error(/ORQ_BROWSER \{"fatal":"([^"]*)"/.exec(stdout)?.[1] ?? (stderr.trim().split("\n").pop()?.slice(-200) || error?.message || "the browser runner gave no answer")));
    });
  });
}
