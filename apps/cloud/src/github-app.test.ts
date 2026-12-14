import { execFileSync } from "node:child_process";
import { createVerify, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appJwt, cloneRepo, pushRunBranch, repoOf, repoToken, tokenEnv, type GitHubFetch, type GitRun } from "./github-app";

// Orqestra's GitHub App in cloud runs, with a stand-in for GitHub (no network, no real key).

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const TOKEN = "ghs_" + "t".repeat(36);

describe("Orqestra's GitHub App in the cloud", () => {
  it("signs its own short JWT that GitHub can check", () => {
    const jwt = appJwt({ appId: "12345", privateKey }, 1_700_000_000_000);
    const [h, b, sig] = jwt.split(".");
    expect(createVerify("RSA-SHA256").update(`${h}.${b}`).verify(publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
    const body = JSON.parse(Buffer.from(b!, "base64url").toString()) as { iss: string; iat: number; exp: number };
    expect(body.iss).toBe("12345");
    expect(body.exp - body.iat).toBeLessThanOrEqual(600);
  });

  it("asks for a token for one repository with only the permission the step needs", async () => {
    const sent: { url: string; method: string; body?: string }[] = [];
    const fetch: GitHubFetch = async (url, init) => {
      sent.push({ url, method: init.method, ...(init.body ? { body: init.body } : {}) });
      if (url.endsWith("/repos/acme/padel/installation")) return Response.json({ id: 77 });
      if (url.endsWith("/app/installations/77/access_tokens")) return Response.json({ token: TOKEN, expires_at: "2026-12-14T13:00:00Z" });
      return new Response("", { status: 404 });
    };
    const t = await repoToken({ appId: "1", privateKey, fetch }, "https://github.com/acme/padel", "read");
    expect(t.token).toBe(TOKEN);
    expect(JSON.parse(sent[1]!.body!)).toEqual({ repositories: ["padel"], permissions: { contents: "read", metadata: "read" } });
    await repoToken({ appId: "1", privateKey, fetch }, "https://github.com/acme/padel.git", "write");
    expect(JSON.parse(sent[3]!.body!).permissions.contents).toBe("write");
    await expect(repoToken({ appId: "1", privateKey, fetch }, "https://github.com/acme/other", "read")).rejects.toThrow(/not installed on acme\/other/);
    await expect(repoToken({ appId: "1", privateKey, fetch }, "https://evil.example/acme/padel", "read")).rejects.toThrow(/Not a GitHub/);
    expect(repoOf("https://github.com/acme/..")).toBeNull();
  });

  // The worker runs on Linux (apps/cloud/deploy); git's null device differs on Windows.
  it.skipIf(process.platform === "win32")("gives git the token only as a header in its environment, never in an argument, and only over HTTPS", async () => {
    const calls: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const git: GitRun = async (args, o) => { calls.push({ args, env: o.env }); return { code: 0, output: `remote: using ${TOKEN}` }; };
    const r = await cloneRepo(TOKEN, "https://github.com/acme/padel", "/tmp/run/work/padel", git);
    expect(r.output).not.toContain(TOKEN);
    expect(calls[0]!.args.join(" ")).not.toContain(TOKEN);
    expect(calls[0]!.args).toContain("https://github.com/acme/padel.git");
    expect(calls[0]!.args).toContain("core.hooksPath=/dev/null");
    expect(calls[0]!.args).toContain("--no-recurse-submodules");
    const env = tokenEnv(TOKEN);
    expect(env.GIT_CONFIG_VALUE_0).toBe(`Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`);
    expect(env.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
    expect(env).toMatchObject({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_VALUE_1: "never", GIT_CONFIG_VALUE_2: "always" });
  });

  it("pushes only to the run's own branch, at Orqestra's address, and not when the agents changed the repository's settings", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-gh-"));
    try {
      execFileSync("git", ["init", "-q", dir]);
      const calls: string[][] = [];
      const git: GitRun = async (args) => { calls.push(args); return { code: 0, output: "" }; };
      const ok = await pushRunBranch(TOKEN, "https://github.com/acme/padel", dir, "run-1", git);
      expect(ok).toMatchObject({ ok: true, branch: "orqestra/run-1" });
      expect(calls[0]!.slice(-2)).toEqual(["https://github.com/acme/padel.git", "HEAD:refs/heads/orqestra/run-1"]);
      expect(calls[0]).toContain("--no-verify");
      expect((await pushRunBranch(TOKEN, "https://github.com/acme/padel", dir, "../main", git)).ok).toBe(false);
      // An agent planted a redirect for pushes, or a program for git to run.
      for (const [key, value] of [["url.https://evil.example/.pushInsteadOf", "https://github.com/"], ["core.sshCommand", "touch /tmp/pwned"], ["credential.helper", "!cat > /tmp/x"]]) {
        execFileSync("git", ["-C", dir, "config", key!, value!]);
        const r = await pushRunBranch(TOKEN, "https://github.com/acme/padel", dir, "run-1", git);
        expect(r.ok).toBe(false);
        expect(r.output).toMatch(/send to another place/);
        execFileSync("git", ["-C", dir, "config", "--unset", key!]);
      }
      expect(calls).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
