import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const server = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../server.mjs");

// `docker stop` sends SIGTERM to the server, which runs as process 1 in the container (apps/web/deploy/orqestra-web.service).
describe.skipIf(process.platform === "win32")("the web server on SIGTERM", () => {
  it("ends at once instead of waiting to be killed", async () => {
    const child = spawn(process.execPath, [server], { env: { ...process.env, PORT: "0", ORQESTRA_SUPABASE_URL: "http://127.0.0.1:9", ORQESTRA_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic" }, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (d) => String(d).includes("Orqestra web:") && resolve());
      child.once("exit", (code) => reject(new Error(`exited early with ${code}`)));
    });
    const started = Date.now();
    child.kill("SIGTERM");
    const code = await new Promise((resolve) => child.once("exit", (c) => resolve(c)));
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
  }, 20_000);
});
