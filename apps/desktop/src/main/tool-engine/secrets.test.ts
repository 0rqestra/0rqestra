import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanEnv } from "../team/project-checks";
import { detectSandbox } from "./isolation";
import { commandEnv, OUTPUT_LIMIT, runCommand, sandboxedRunner, type CommandRunner } from "./permissions";
import { HIDDEN_VALUE, isSecretVariable, projectSecrets, secretsInEnvFile } from "./secrets";

// Every value here is made up.
const URL_WITH_PASSWORD = "postgres://app:Pw-made-up-1@db.example.invalid:5432/app";

let dir: string;
beforeEach(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-secrets-"))); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("variables that never reach a command", () => {
  it("are known by their name or by a password in their value", () => {
    for (const [k, v] of [["DATABASE_URL", URL_WITH_PASSWORD], ["REDIS_URL", "redis://:made-up-pw@h:6379"], ["DB", "Server=h;Password=made-up;"], ["STORE", "AccountName=a;AccountKey=bWFkZQ==;"],
      ["AZURE_STORAGE_CONNECTION_STRING", "x"], ["DB_PWD", "x"], ["DB_PASS_WORD", URL_WITH_PASSWORD], ["GITHUB_PAT", "x"], ["SIGNING_PASSPHRASE", "x"], ["OPENAI_API_KEY", "x"]] as const) {
      expect(isSecretVariable(k, v), k).toBe(true);
    }
    for (const [k, v] of [["PATH", "/bin:/usr/bin"], ["PWD", "/p"], ["OLDPWD", "/p"], ["API_URL", "http://localhost:3000/@scope/x"], ["DATABASE_URL", "postgres://localhost/app"], ["LANG", "C"], ["HTTPS_PROXY", "http://me:pw@proxy:8080"]] as const) {
      expect(isSecretVariable(k, v), k).toBe(false);
    }
  });
  it("are left out for agents' commands and for the project's checks", () => {
    for (const env of [commandEnv({ PATH: "/bin", DATABASE_URL: URL_WITH_PASSWORD }), cleanEnv({ PATH: "/bin", DATABASE_URL: URL_WITH_PASSWORD })]) {
      expect(env.PATH).toBe("/bin");
      expect(env.DATABASE_URL).toBeUndefined();
    }
  });
});

describe("the project's .env in what a command prints", () => {
  it("finds the secret values, and leaves ordinary settings alone", () => {
    const text = [`DATABASE_URL=${URL_WITH_PASSWORD}`, "export API_KEY='made-up-key-123' # mine", "STRIPE_SECRET=made-up-456 # test", "PORT=3000", "AUTH_URL=http://localhost:3000", "SESSION_TIMEOUT=86400000",
      "JWT_SECRET=development", "NODE_ENV=production-like-1", "PRIVATE_KEY=\"-----BEGIN X-----\nbWFkZS11cC1saW5lLTE=\n-----END X-----\"", "# OLD_KEY=not-a-setting-1"].join("\n");
    const found = secretsInEnvFile(text);
    expect(found).toEqual(expect.arrayContaining([URL_WITH_PASSWORD, "Pw-made-up-1", "made-up-key-123", "made-up-456", "bWFkZS11cC1saW5lLTE="]));
    for (const v of ["3000", "http://localhost:3000", "86400000", "development", "production-like-1", "not-a-setting-1"]) expect(found, v).not.toContain(v);
  });
  it("reads the project's own files and its packages', never the examples", () => {
    fs.mkdirSync(path.join(dir, "apps", "api"), { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules", "x"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".env.local"), "A_KEY=made-up-top-1");
    fs.writeFileSync(path.join(dir, ".env.example"), "A_KEY=made-up-example-1");
    fs.writeFileSync(path.join(dir, "apps", "api", ".env"), "A_KEY=made-up-package-1");
    fs.writeFileSync(path.join(dir, "node_modules", "x", ".env"), "A_KEY=made-up-module-1");
    expect(projectSecrets(dir).sort()).toEqual(["made-up-package-1", "made-up-top-1"]);
  });

  const sandbox = process.platform === "win32" ? null : detectSandbox();
  const runners: [string, CommandRunner | null][] = [["without a sandbox", runCommand], ["in the real sandbox", sandbox && sandboxedRunner(sandbox)]];
  for (const [name, runner] of runners) {
    it.skipIf(!runner || process.platform === "win32")(`hides them from the agent, while the project's code still reads them (${name})`, async () => {
      fs.writeFileSync(path.join(dir, ".env"), `API_KEY=made-up-key-123\nDATABASE_URL=${URL_WITH_PASSWORD}\nPORT=3000\n`);
      const run = (command: string) => runner!(command, { cwd: dir, timeoutMs: 30_000, signal: new AbortController().signal });
      const shown = await run("cat .env; echo the end");
      expect(shown.output).toBe(`API_KEY=${HIDDEN_VALUE}\nDATABASE_URL=${HIDDEN_VALUE}\nPORT=3000\nthe end\n`);
      expect((await run("test \"$(grep -c made-up-key-123 .env)\" = 1")).code).toBe(0);
      // Also when the output is long, and only its end is kept.
      const long = await run("i=0; while [ $i -lt 9000 ]; do echo made-up-key-123; i=$((i+1)); done");
      expect(long.output.length).toBeLessThan(OUTPUT_LIMIT + 100);
      expect(long.output).not.toMatch(/made-up|key-123/);
    });
  }
});
