import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanEnv, localCheckRunner } from "../team/project-checks";
import { detectSandbox } from "./isolation";
import { commandEnv, OUTPUT_LIMIT, runCommand, sandboxedRunner, type CommandRunner } from "./permissions";
import { HIDDEN_VALUE, isSecretVariable, isWithheld, projectSecrets, secretsInEnvFile, withheldLine } from "./secrets";

// Every value here is made up.
const URL_WITH_PASSWORD = "postgres://app:Pw-made-up-1@db.example.invalid:5432/app";

// Looks like a generated key, and is not one.
const RANDOM = `${"aB3x".repeat(5)}`;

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
  it("are known by whole parts of their name, not by letters inside a word", () => {
    for (const [k, v] of [["KEYCLOAK_REALM", "my-realm-prod-1"], ["AUTH_PROVIDER", "keycloak-internal-1"], ["REDIS_KEY_PREFIX", "shop:prod:v2:cache"], ["AUTHOR", "Someone Made-Up 1"], ["TOKENIZER_MODEL", "Xenova/bert-base-uncased-v2-L12"],
      ["AUTH_HOST", "auth.example.invalid"], ["AUTH_HEADER", "X-Internal-User-1"], ["KEYBOARD_LAYOUT", "se-latin-1"], ["TOKEN_ISSUER", "example-issuer-1"], ["MONKEY", "chimpanzee-1"], ["COMPASS_MODE", "north-up-1"]] as const) {
      expect(isSecretVariable(k, v), k).toBe(false);
      expect(secretsInEnvFile(`${k}=${v}`), k).toEqual([]);
    }
    for (const k of ["KEYCLOAK_ADMIN_PASSWORD", "AUTH_TOKEN", "REDIS_KEY", "apiKey", "dbPassword", "APIKEY", "PGPASSWORD", "JWTSECRET", "CLIENTSECRET", "NPM_AUTHTOKEN", "SMTP_PASS", "SSHPASS", "MYSQL_PWD", "REDISCLI_AUTH",
      "API_KEY_2", "TOKEN1", "AWS_ACCESS_KEY_ID", "SSH_AUTH_SOCK", "SESSION_ID", "GOOGLE_APPLICATION_CREDENTIALS", "NEXTAUTH_SECRET", "SECRET_KEY_BASE", "CONNECTION_STRING", "CONNECTIONSTRING", "npm.token", "MY-API-KEY"]) {
      expect(isSecretVariable(k, "made-up-value-1"), k).toBe(true);
    }
  });
  it("are known by the value also when the name says something else", () => {
    for (const [k, v] of [["AUTH_HEADER", "Bearer made-up-value-1"], ["AUTH_HEADER", RANDOM], ["OPENAIKEY", RANDOM], ["KEYCLOAK_REALM", RANDOM], ["GREETING", `gh${"p_"}${RANDOM}`], ["THING", `ey${"J"}${RANDOM}.${RANDOM}.${RANDOM}`],
      ["CERT", `-----BEGIN ${"PRIVATE"} KEY-----\nx`]] as const) {
      expect(isSecretVariable(k, v), k).toBe(true);
      expect(secretsInEnvFile(`${k}="${v}"`).length, k).toBeGreaterThan(0);
    }
    expect(isSecretVariable("DESCRIPTION", "Basic authentication")).toBe(false);
    expect(isSecretVariable("BUILD_COMMIT", "0123456789abcdef0123456789abcdef01234567")).toBe(false);
  });
  it("reach a command when they only lead to this computer, and are still hidden in what it prints", () => {
    for (const v of ["postgres://app:made-up-pw-1@localhost:5432/app", "redis://:made-up-pw-1@127.0.0.1:6379", "postgresql://app:made-up-pw-1@[::1]/app", "Server=tcp:localhost,1433;User Id=sa;Password=made-up-pw-1;", "Host=127.0.0.1;Port=5432;Password=made-up-pw-1"]) {
      expect(isWithheld("DATABASE_URL", v), v).toBe(false);
      expect(commandEnv({ DATABASE_URL: v }).DATABASE_URL, v).toBe(v);
      expect(cleanEnv({ DATABASE_URL: v }).DATABASE_URL, v).toBe(v);
      expect(secretsInEnvFile(`DATABASE_URL=${v}`), v).toContain(v);
    }
    for (const v of [URL_WITH_PASSWORD, "postgres://app:made-up-pw-1@localhost.example.invalid/app", "postgres://app:pw@localhost@db.example.invalid/app", "postgres://app:made-up-pw-1@localhost/app?host=db.example.invalid",
      "mongodb://app:made-up-pw-1@localhost:1,db.example.invalid:2/app", "Password=made-up-pw-1;", "Server=localhost;Server=db.example.invalid;Password=made-up-pw-1"]) expect(isWithheld("DATABASE_URL", v), v).toBe(true);
    expect(isWithheld("DB_PASSWORD", "postgres://app:made-up-pw-1@localhost/app")).toBe(true);
  });
  it("are named in a check's result, never with their values", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), '{"scripts":{"test":"x"}}');
    const r = await localCheckRunner({ enabled: () => true, env: { PATH: "/bin", DATABASE_URL: URL_WITH_PASSWORD, MY_SECRET: "made-up-value-1", LOCAL_URL: "redis://:made-up-pw-1@localhost" }, spawn: async () => ({ code: 1, out: "fail 1", timedOut: false }) }).run("test", dir);
    expect(r.output).toMatch(/fail 1\n\[Not passed on to the check[^\]]*: DATABASE_URL, MY_SECRET\.?[^\]]*\]$/);
    expect(r.output).not.toMatch(/made-up|Pw-/i);
    expect(withheldLine({ PATH: "/bin" })).toBe("");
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
  it("leaves addresses and paths alone, except under a name that says password, secret or token", () => {
    for (const line of ["AUTH_SERVER_KEY=auth-service:8080", "SESSION_STORE=redis.internal.invalid:6379", "SIGNING_KEY=./keys/dev1.pem", "SIGNING_KEY=keys/dev/server1.pem", "PRIVATE_KEY=/run/keys/dev-server-1", "AUTH=127.0.0.1:9000"]) expect(secretsInEnvFile(line), line).toEqual([]);
    for (const line of ["DB_PASSWORD=correct-horse:1234", "APP_SECRET=some/made/up/words", `API_KEY=/${RANDOM}`, `API_KEY=${RANDOM}/${RANDOM}`, "TOKEN=https://h.example.invalid/x?token=made-up-1"]) expect(secretsInEnvFile(line).length, line).toBe(1);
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
