import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const tool = path.resolve("apps/cloud/deploy/worker-token.mjs");
let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-token-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const run = (...args: string[]) => {
  try {
    return { ok: true, out: execFileSync(process.execPath, [tool, ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    return { ok: false, out: String((e as { stderr?: string }).stderr ?? e) };
  }
};

describe("worker-token.mjs", () => {
  it("writes a signed worker token to a file only its owner reads, and prints only the SQL that registers it", () => {
    const secret = "s".repeat(40);
    fs.writeFileSync(path.join(dir, "secret"), `${secret}\n`);
    const r = run("--worker", "do-ams3-1", "--secret-file", "secret", "--out", "worker.jwt", "--days", "30");
    expect(r.ok).toBe(true);
    const token = fs.readFileSync(path.join(dir, "worker.jwt"), "utf8").trim();
    // Windows has no Unix file modes; the worker runs on Linux.
    if (process.platform !== "win32") expect(fs.statSync(path.join(dir, "worker.jwt")).mode & 0o777).toBe(0o600);
    expect(r.out).not.toContain(token);
    expect(r.out).not.toContain(secret);
    const [h, b, sig] = token.split(".");
    expect(createHmac("sha256", secret).update(`${h}.${b}`).digest("base64url")).toBe(sig);
    const claims = JSON.parse(Buffer.from(b!, "base64url").toString("utf8")) as Record<string, unknown>;
    expect(claims).toMatchObject({ role: "cloud_worker", worker_id: "do-ams3-1" });
    expect(claims.sub).toBeUndefined();
    expect(Number(claims.exp) - Number(claims.iat)).toBe(30 * 86_400);
    expect(r.out).toContain(`select public.admin_cloud_worker_register('do-ams3-1', '${String(claims.jti)}', '${new Date(Number(claims.exp) * 1000).toISOString()}');`);
  });

  it("refuses a bad worker name, a long life, a short secret, and never overwrites a token", () => {
    fs.writeFileSync(path.join(dir, "secret"), "s".repeat(40));
    fs.writeFileSync(path.join(dir, "short"), "abc");
    expect(run("--worker", "a b", "--secret-file", "secret", "--out", "t").ok).toBe(false);
    expect(run("--worker", "w", "--secret-file", "secret", "--out", "t", "--days", "91").ok).toBe(false);
    expect(run("--worker", "w", "--secret-file", "short", "--out", "t").ok).toBe(false);
    fs.writeFileSync(path.join(dir, "t"), "old");
    expect(run("--worker", "w", "--secret-file", "secret", "--out", "t").ok).toBe(false);
    expect(fs.readFileSync(path.join(dir, "t"), "utf8")).toBe("old");
  });
});
