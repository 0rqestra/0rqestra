import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gatewayModels, readConfig, tokenDaysLeft } from "./main";

const BASE = {
  ORQ_WORKER_ID: "do-ams3-1",
  ORQ_SUPABASE_URL: "https://example.supabase.co",
  ORQ_SUPABASE_PUBLISHABLE_KEY: "pk-test",
  ORQ_WORKER_JWT: "jwt-test",
  ORQ_WORK_ROOT: "/var/lib/orqestra/runs",
};

describe("worker settings", () => {
  it("reads a production configuration with gVisor and isolation on by default", () => {
    const r = readConfig({ ...BASE });
    expect("config" in r && r.config).toMatchObject({ runtime: "runsc", isolation: true, egressPort: 3128, mirrorPort: 3129, preview: null, github: null });
  });

  it("names what is missing or wrong, never the values", () => {
    const r = readConfig({ ...BASE, ORQ_WORKER_JWT: "", ORQ_SUPABASE_URL: "http://example.com", ORQ_RUNTIME: "runc", ORQ_PREVIEW_DOMAIN: "preview.example.com", ORQ_PREVIEW_SECRET: "short" });
    expect("problems" in r && r.problems).toEqual(["ORQ_SUPABASE_URL", "ORQ_WORKER_JWT", "ORQ_RUNTIME (runsc is required while ORQ_ISOLATION is on)", "ORQ_PREVIEW_SECRET"]);
    expect(JSON.stringify(r)).not.toContain("short");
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

describe("the worker's token expiry", () => {
  it("reads the days left from the token's exp claim, and nothing from a malformed token", () => {
    const now = Date.UTC(2026, 11, 14);
    const body = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    expect(tokenDaysLeft(`h.${body({ exp: now / 1000 + 3 * 86_400 })}.s`, now)).toBe(3);
    expect(tokenDaysLeft(`h.${body({ role: "cloud_worker" })}.s`, now)).toBeNull();
    expect(tokenDaysLeft("not a token", now)).toBeNull();
  });
});
