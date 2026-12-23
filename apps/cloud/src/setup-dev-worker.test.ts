import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// apps/cloud/deploy/setup-dev-worker.sh: it makes the Dev worker's settings file on the machine with a password that never leaves it, installs the unit without starting it, and prints only
// the bcrypt hash. Run here with a throwaway /etc and a fake hasher (the real one is on the machine), and as a normal user (ORQ_SETUP_TEST=1).
const script = path.resolve(__dirname, "../deploy/setup-dev-worker.sh");
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
const KEY = "sb_publishable_AbCdEfGhIjKlMnOpQrStUv_0123456789";
const FAKE_HASH = `$2b$10$${"a".repeat(53)}`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-setup-dev-"));
  roots.push(root);
  const here = path.join(root, "here");
  const etc = path.join(root, "etc");
  const units = path.join(root, "units");
  const bin = path.join(root, "bin");
  for (const d of [here, etc, units, bin]) fs.mkdirSync(d);
  fs.copyFileSync(script, path.join(here, "setup-dev-worker.sh"));
  for (const f of ["worker-dev.env.example", "orqestra-worker-dev.service"]) fs.copyFileSync(path.join(path.dirname(script), f), path.join(here, f));
  // A hasher that records what it was given on standard input (so the test can see it was the file's password) and prints a bcrypt-shaped line.
  fs.writeFileSync(path.join(bin, "mkpasswd"), `#!/bin/bash\ncat > "${root}/hasher-stdin"\necho '${FAKE_HASH}'\n`, { mode: 0o755 });
  // No python bcrypt and no htpasswd: only the fake mkpasswd is found.
  fs.writeFileSync(path.join(bin, "python3"), "#!/bin/bash\nexit 1\n", { mode: 0o755 });
  const run = (args: string[] = [], env: Record<string, string> = {}) => {
    const r = spawnSync("bash", [path.join(here, "setup-dev-worker.sh"), ...args], {
      env: { PATH: `${bin}:/usr/bin:/bin`, ORQ_SETUP_TEST: "1", ORQ_ETC: etc, ORQ_UNIT_DIR: units, ORQ_SUPABASE_PUBLISHABLE_KEY: KEY, ...env },
      encoding: "utf8",
    });
    return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
  };
  const envFile = path.join(etc, "worker-dev.env");
  const value = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(fs.readFileSync(envFile, "utf8"))?.[1] ?? "";
  return { root, bin, etc, units, run, envFile, value, stdin: () => fs.readFileSync(path.join(root, "hasher-stdin"), "utf8") };
}

describe.skipIf(process.platform === "win32")("preparing the Dev hosting worker on the machine", () => {
  it("makes the settings file with a generated password and secret, root-only, and prints nothing but the registration line", () => {
    const s = setup();
    const r = s.run();
    expect(r.code).toBe(0);
    expect(fs.statSync(s.envFile).mode & 0o777).toBe(0o600);
    const password = s.value("ORQ_WORKER_PASSWORD");
    const secret = s.value("ORQ_HOSTING_SECRET");
    expect(password).toMatch(/^[A-Za-z0-9]{43}$/);
    expect(secret).toMatch(/^[A-Za-z0-9]{48}$/);
    expect(s.value("ORQ_SUPABASE_PUBLISHABLE_KEY")).toBe(KEY);
    expect(s.value("ORQ_WORKER_EMAIL")).toBe("dev-hosting-1@workers.invalid");
    expect(s.value("ORQ_WORKER_ID")).toBe("dev-hosting-1");
    expect(s.value("ORQ_MODE")).toBe("hosting");
    // Standard output is one JSON line: the id, the e-mail and the hash. Neither stream holds the password or the secret.
    expect(JSON.parse(r.out.trim())).toEqual({ worker: "dev-hosting-1", email: "dev-hosting-1@workers.invalid", bcrypt: FAKE_HASH });
    expect(r.out.trim().split("\n")).toHaveLength(1);
    expect(r.all).not.toContain(password);
    expect(r.all).not.toContain(secret);
    // The hasher was given the file's password on standard input, so the hash is of the password that is on the machine.
    expect(s.stdin().trim()).toBe(password);
  });

  it("keeps /etc/orqestra as it is on the machine (root-only, 0700): an existing folder is never chmod'ed, a missing one is made 0700", () => {
    const s = setup();
    fs.chmodSync(s.etc, 0o700);
    const before = fs.statSync(s.etc);
    expect(s.run().code).toBe(0);
    const after = fs.statSync(s.etc);
    expect(after.mode & 0o777).toBe(0o700);
    expect([after.uid, after.gid]).toEqual([before.uid, before.gid]);
    // Also for a stricter mode than the script would choose, and again after a rotation.
    fs.chmodSync(s.etc, 0o500);
    fs.chmodSync(s.etc, 0o700);
    expect(s.run(["--rotate"]).code).toBe(0);
    expect(fs.statSync(s.etc).mode & 0o777).toBe(0o700);
    const fresh = setup();
    fs.rmSync(fresh.etc, { recursive: true });
    expect(fresh.run().code).toBe(0);
    expect(fs.statSync(fresh.etc).mode & 0o777).toBe(0o700);
    const code = fs.readFileSync(script, "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(code).not.toMatch(/(chmod|chown)[^\n]*"\$ETC"/);
    expect(code).not.toMatch(/install -d[^\n]*(755|-o root)/);
  });

  it("installs the unit as a file and never enables or starts it", () => {
    const s = setup();
    s.run();
    expect(fs.existsSync(path.join(s.units, "orqestra-worker-dev.service"))).toBe(true);
    const code = fs.readFileSync(script, "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(code).not.toMatch(/systemctl\s+(enable|start|restart|reload-or-restart)/);
    expect(code).not.toMatch(/\bdocker\b|\biptables\b|\bufw\b/);
  });

  it("keeps the password it already made when run again, gives the same registration line, and makes a new one only for --rotate", () => {
    const s = setup();
    s.run();
    const first = s.value("ORQ_WORKER_PASSWORD");
    const again = s.run();
    expect(again.code).toBe(0);
    expect(s.value("ORQ_WORKER_PASSWORD")).toBe(first);
    expect(again.err).toMatch(/already exists and is kept/);
    expect(s.run(["--rotate"]).code).toBe(0);
    expect(s.value("ORQ_WORKER_PASSWORD")).not.toBe(first);
    expect(fs.readdirSync(s.etc)).toEqual(["worker-dev.env"]);
  });

  it("refuses a missing key, a service key and anything that is not a publishable key, and writes nothing", () => {
    const s = setup();
    const jwt = (role: string) => `eyJ${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url").slice(3)}.${Buffer.from(JSON.stringify({ role, iss: "supabase", ref: "x".repeat(20) })).toString("base64url")}.${"s".repeat(43)}`;
    for (const bad of ["", "not a key", "sb_secret_AbCdEfGhIjKlMnOpQrStUv_0123456789", jwt("service_role"), "sb_publishable_short"]) {
      const r = s.run([], { ORQ_SUPABASE_PUBLISHABLE_KEY: bad });
      expect(r.code, bad).toBe(2);
      expect(r.err).toMatch(/refused/);
      expect(fs.existsSync(s.envFile)).toBe(false);
    }
    // An anon JWT (the old style of publishable key) is accepted.
    expect(s.run([], { ORQ_SUPABASE_PUBLISHABLE_KEY: jwt("anon") }).code).toBe(0);
  });

  it("says what is missing instead of making a weak hash when no bcrypt tool exists", () => {
    const s = setup();
    // A PATH with only the tools the script needs, so a real mkpasswd or htpasswd on the machine running the test cannot be found.
    const lean = path.join(s.root, "lean");
    fs.mkdirSync(lean);
    for (const tool of ["bash", "awk", "head", "base64", "tr", "sed", "cut", "grep", "install", "mktemp", "chmod", "mv", "id", "rm", "chown", "cat", "dirname", "printf"]) {
      const found = ["/usr/bin", "/bin"].map((d) => path.join(d, tool)).find((f) => fs.existsSync(f));
      if (found) fs.symlinkSync(found, path.join(lean, tool));
    }
    fs.writeFileSync(path.join(lean, "python3"), "#!/bin/bash\nexit 1\n", { mode: 0o755 });
    const r = s.run([], { PATH: lean });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/no bcrypt tool here/);
    expect(r.out).toBe("");
  });

  it("leaves the Commercial worker's settings alone", () => {
    const s = setup();
    fs.writeFileSync(path.join(s.etc, "worker.env"), "ORQ_WORKER_PASSWORD=commercial-secret\n", { mode: 0o600 });
    s.run();
    s.run(["--rotate"]);
    expect(fs.readFileSync(path.join(s.etc, "worker.env"), "utf8")).toBe("ORQ_WORKER_PASSWORD=commercial-secret\n");
  });
});

describe("setup-dev-worker.sh format", () => {
  it("has Unix line endings and a bash shebang", () => {
    const text = fs.readFileSync(script, "utf8");
    expect(text).not.toContain("\r");
    expect(text.startsWith("#!/usr/bin/env bash\n")).toBe(true);
  });
});
