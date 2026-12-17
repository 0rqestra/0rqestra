import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkAuth, gatewayModels, readConfig, type WorkerConfig } from "./main";

const BASE = {
  ORQ_WORKER_ID: "do-ams3-1",
  ORQ_SUPABASE_URL: "https://example.supabase.co",
  ORQ_SUPABASE_PUBLISHABLE_KEY: "pk-test",
  ORQ_WORKER_EMAIL: "worker-do-ams3-1@workers.example.com",
  ORQ_WORKER_PASSWORD: "a-long-random-password-for-tests",
  ORQ_WORK_ROOT: "/var/lib/orqestra/runs",
};

describe("worker settings", () => {
  it("reads a production configuration with gVisor and isolation on by default", () => {
    const r = readConfig({ ...BASE });
    expect("config" in r && r.config).toMatchObject({ runtime: "runsc", isolation: true, egressPort: 3128, mirrorPort: 3129, preview: null, github: null });
  });

  it("names what is missing or wrong, never the values", () => {
    const r = readConfig({ ...BASE, ORQ_WORKER_PASSWORD: "short", ORQ_SUPABASE_URL: "http://example.com", ORQ_RUNTIME: "runc", ORQ_PREVIEW_DOMAIN: "preview.example.com", ORQ_PREVIEW_SECRET: "short" });
    expect("problems" in r && r.problems).toEqual(["ORQ_SUPABASE_URL", "ORQ_WORKER_PASSWORD", "ORQ_RUNTIME (runsc is required while ORQ_ISOLATION is on)", "ORQ_PREVIEW_SECRET"]);
    expect(JSON.stringify(r)).not.toContain("short");
  });

  it("keeps previews off the app's domain", () => {
    const secret = "x".repeat(40);
    for (const d of ["orqestra.se", "preview.orqestra.se"]) {
      expect(readConfig({ ...BASE, ORQ_PREVIEW_DOMAIN: d, ORQ_PREVIEW_SECRET: secret })).toEqual({ problems: ["ORQ_PREVIEW_DOMAIN"] });
    }
    const r = readConfig({ ...BASE, ORQ_PREVIEW_DOMAIN: "orqestra-sites.se", ORQ_PREVIEW_SECRET: secret });
    expect("config" in r && r.config.preview?.domain).toBe("orqestra-sites.se");
  });

  // The worker runs on Linux: its settings take absolute Linux paths.
  it.skipIf(process.platform === "win32")("reads the GitHub App key from a file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-main-"));
    const key = path.join(dir, "app.pem");
    fs.writeFileSync(key, "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n");
    const r = readConfig({ ...BASE, ORQ_GITHUB_APP_ID: "123", ORQ_GITHUB_APP_KEY_FILE: key });
    expect("config" in r && r.config.github?.appId).toBe("123");
    expect(readConfig({ ...BASE, ORQ_GITHUB_APP_ID: "123", ORQ_GITHUB_APP_KEY_FILE: path.join(dir, "missing.pem") })).toEqual({ problems: ["ORQ_GITHUB_APP_KEY_FILE (unreadable)"] });
  });
});

describe("gateway models", () => {
  it("lists the models with the run's token and the listed prices", async () => {
    const seen: Record<string, string>[] = [];
    const fetchFake = (async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      return new Response(JSON.stringify({ data: [{ id: "model-a", orqestra: { tools: true, output_per_million: 2, input_per_million: 0.5 } }, { id: "bad id!" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const models = await gatewayModels({ url: "https://example.supabase.co/", apiKey: "pk", token: "orqrun_x", fetch: fetchFake });
    expect(models.map((m) => [m.id, m.outputPrice, m.inputPrice])).toEqual([["model-a", 2, 0.5]]);
    expect(seen[0]?.["x-orqestra-run-token"]).toBe("orqrun_x");
  });
});

describe("the auth check on the server", () => {
  const body = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const token = (claims: object) => `h.${body(claims)}.s`;
  const config = (readConfig({ ...BASE }) as { config: WorkerConfig }).config;
  // Supabase as the checks see it: the sign-in, then PostgREST answering in the token's role.
  const supabase = (claims: object, answer: (fn: string, args: Record<string, unknown>) => number) =>
    (async (url: string, init: { body?: string }) => {
      if (url.includes("/auth/v1/token")) return new Response(JSON.stringify({ access_token: token(claims), refresh_token: "r", expires_in: 3600 }), { status: 200 });
      const fn = url.split("/rpc/")[1] ?? "";
      const args = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
      const status = answer(fn, args);
      return new Response(status === 200 ? "null" : JSON.stringify({ message: fn === "cloud_run_heartbeat" ? "worker_not_allowed" : "permission denied" }), { status });
    }) as unknown as typeof fetch;

  it("passes when the worker signs in as cloud_worker, may do its own work and nothing else", async () => {
    const lines: string[] = [];
    const ok = await checkAuth(config, (l) => lines.push(l), supabase({ role: "cloud_worker", worker_id: "do-ams3-1" }, (fn, a) => (fn === "cloud_run_heartbeat" && a.p_worker === "do-ams3-1" ? 200 : 403)));
    expect(ok).toBe(true);
    expect(lines.every((l) => l.startsWith("PASS"))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/h\.[A-Za-z0-9_-]+\.s/);
  });

  it("fails when the hook is off (an ordinary user's token), and when a person's function answers", async () => {
    const lines: string[] = [];
    expect(await checkAuth(config, (l) => lines.push(l), supabase({ role: "authenticated" }, () => 200))).toBe(false);
    expect(lines[0]).toMatch(/FAIL .*access token hook/);
    const more: string[] = [];
    expect(await checkAuth(config, (l) => more.push(l), supabase({ role: "cloud_worker", worker_id: "do-ams3-1" }, (fn, a) => (fn === "my_ai_billing" || (fn === "cloud_run_heartbeat" && a.p_worker === "do-ams3-1") ? 200 : 403)))).toBe(false);
    expect(more.filter((l) => l.startsWith("FAIL"))).toEqual(["FAIL my_ai_billing is refused (200)"]);
  });
});
