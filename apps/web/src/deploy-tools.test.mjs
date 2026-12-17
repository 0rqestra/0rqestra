// Tests for the web app's droplet deploy tools (deploy/orqestra-web-deploy and deploy/orqestra-web-ssh) in a sandbox.
// docker and systemctl are stand-ins that start the REAL web server (server.mjs from the release folder) with node on
// the port the unit or the container would use, so the acceptance checks run against the real server. Every path the
// tool touches is under a test root, which the tool honours only when it does not run as root; when these tests run as
// root (a container), the tool is started as "nobody". Linux only (bash, flock, GNU tar).
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, "..");
const DEPLOY = path.join(WEB, "deploy");
const AS_ROOT = process.getuid?.() === 0;
const COM = "https://pcvfhmoedimxzpvsybkh.supabase.co";

const MOCKS = {
  // docker run: starts node server.mjs from the mounted folder on the published port, with the env file and -e values.
  docker: `#!/bin/bash
# Like the real docker daemon, the servers it starts do not inherit the tool's lock (fd 9).
exec 9>&-
echo "docker $*" >> "$MOCK/log"
stop() { [ -f "$MOCK/pid-$1" ] && kill "$(cat "$MOCK/pid-$1")" 2>/dev/null; rm -f "$MOCK/pid-$1"; }
case "$1" in
  rm) stop "\${@: -1}" ;;
  run)
    shift; name=""; envfile=""; src=""; port=""; extra=()
    while [ $# -gt 0 ]; do
      case "$1" in
        --name) name="$2"; shift 2 ;;
        --env-file) envfile="$2"; shift 2 ;;
        -e) extra+=("$2"); shift 2 ;;
        -v) src="\${2%%:/app*}"; shift 2 ;;
        -p) port="$(sed -n 's/^127.0.0.1:\\([0-9]*\\):8080$/\\1/p' <<< "$2")"; shift 2 ;;
        *) shift ;;
      esac
    done
    stop "$name"
    (cd "$src" && exec env -i PATH=/usr/bin:/bin $(grep -E '^[A-Z_]+=' "$envfile") "\${extra[@]}" PORT="$port" "$NODE_BIN" server.mjs > "$MOCK/out-$name" 2>&1) &
    echo $! > "$MOCK/pid-$name"; echo cid ;;
esac
exit 0
`,
  // systemctl restart <unit>: starts the unit's server from its folder. mock/fail-version makes a unit not start when
  // its folder holds that version (a release that passes the start test but fails as the service).
  systemctl: `#!/bin/bash
exec 9>&-
echo "systemctl $*" >> "$MOCK/log"
R="$ORQ_WEB_TEST_ROOT"
case "$2" in
  orqestra-web) dir="$R/opt/orqestra-web"; env="$R/etc/orqestra-web/env"; port=8810; admin=0 ;;
  orqestra-web-admin) dir="$R/opt/orqestra-web"; env="$R/etc/orqestra-web/env"; port=8811; admin=1 ;;
  orqestra-web-staging) dir="$R/opt/orqestra-web-staging"; env="$R/etc/orqestra-web/staging.env"; port=8812; admin=0 ;;
  *) exit 0 ;;
esac
case "$1" in
  is-enabled) [ "$2" != orqestra-web-admin ] || [ -f "$MOCK/admin-enabled" ]; exit $? ;;
  is-active) [ -f "$MOCK/pid-unit-$2" ] && kill -0 "$(cat "$MOCK/pid-unit-$2")" 2>/dev/null && echo active || echo inactive; exit 0 ;;
  restart)
    [ -f "$MOCK/pid-unit-$2" ] && kill "$(cat "$MOCK/pid-unit-$2")" 2>/dev/null; rm -f "$MOCK/pid-unit-$2"
    if [ -f "$MOCK/fail-version" ] && [ "$(cat "$dir/version.txt" 2>/dev/null)" = "$(cat "$MOCK/fail-version")" ]; then exit 0; fi
    (cd "$dir" && exec env -i PATH=/usr/bin:/bin $(grep -E '^[A-Z_]+=' "$env") PORT="$port" ORQESTRA_WEB_ADMIN="$admin" "$NODE_BIN" server.mjs > "$MOCK/out-unit-$2" 2>&1) &
    echo $! > "$MOCK/pid-unit-$2" ;;
esac
exit 0
`,
  sleep: `#!/bin/bash
exec /bin/sleep 0.2
`,
};

let box = "";
let root = "";
let mock = "";

function run(tool, args, opts = {}) {
  const env = { PATH: `${box}/bin:/usr/bin:/bin`, ORQ_WEB_TEST_ROOT: root, MOCK: mock, NODE_BIN: process.execPath, LC_ALL: "C", ...opts.env };
  const command = AS_ROOT ? "setpriv" : "bash";
  const argv = AS_ROOT
    ? ["--reuid=65534", "--regid=65534", "--clear-groups", "/usr/bin/env", "-i", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), "bash", `${box}/${tool}`, ...args]
    : [`${box}/${tool}`, ...args];
  const res = spawnSync(command, argv, { input: opts.input, encoding: "utf8", env: AS_ROOT ? {} : env, maxBuffer: 16 * 1024 * 1024, timeout: 120_000 });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}
const tool = (args, input) => run("orqestra-web-deploy", args, { input });
const version = (port) => spawnSync("curl", ["-fsS", "--max-time", "3", `http://127.0.0.1:${port}/app/config.js`], { encoding: "utf8" }).stdout.match(/"version":"([^"]+)"/)?.[1];
const has = (p) => fs.existsSync(path.join(root, p));
const log = () => (fs.existsSync(path.join(mock, "log")) ? fs.readFileSync(path.join(mock, "log"), "utf8") : "");

// A release folder like the one CI packs (server, its modules, the site, the admin panel, a built app).
function release(dir, { broken = false } = {}) {
  fs.mkdirSync(path.join(dir, "src/server"), { recursive: true });
  fs.copyFileSync(path.join(WEB, "server.mjs"), path.join(dir, "server.mjs"));
  if (broken) fs.appendFileSync(path.join(dir, "server.mjs"), "\nthis is not javascript(\n");
  for (const f of fs.readdirSync(path.join(WEB, "src/server")).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))) {
    fs.copyFileSync(path.join(WEB, "src/server", f), path.join(dir, "src/server", f));
  }
  fs.cpSync(path.join(WEB, "site"), path.join(dir, "site"), { recursive: true });
  fs.cpSync(path.join(WEB, "admin"), path.join(dir, "admin"), { recursive: true });
  fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
  fs.writeFileSync(path.join(dir, "dist/index.html"), "<!doctype html><title>Orqestra</title>");
  return dir;
}
const pack = (dir, names = ["server.mjs", "src/server", "dist", "site", "admin"]) => execFileSync("tar", ["-czf", "-", "-C", dir, ...names], { maxBuffer: 64 * 1024 * 1024 });
let good;

function writeEnv(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode: 0o600 });
}
function install(env, tag) {
  const target = path.join(root, env === "staging" ? "opt/orqestra-web-staging" : "opt/orqestra-web");
  release(target);
  fs.writeFileSync(path.join(target, "version.txt"), `${tag}\n`);
  if (AS_ROOT) execFileSync("chown", ["-R", "65534:65534", target]);
}

const linuxOnly = process.platform === "linux" && spawnSync("bash", ["-c", "command -v flock && command -v setpriv && command -v curl"]).status === 0;

describe.skipIf(!linuxOnly)("web deploy tool (real server, sandbox)", () => {
  beforeEach(() => {
    box = fs.mkdtempSync(path.join(os.tmpdir(), "orq-web-deploy-"));
    fs.chmodSync(box, 0o777);
    root = path.join(box, "root");
    mock = path.join(box, "mock");
    for (const d of [root, mock, path.join(box, "bin"), path.join(root, "opt")]) fs.mkdirSync(d, { recursive: true });
    for (const [name, body] of Object.entries(MOCKS)) fs.writeFileSync(path.join(box, "bin", name), body, { mode: 0o755 });
    for (const t of ["orqestra-web-deploy", "orqestra-web-ssh"]) fs.copyFileSync(path.join(DEPLOY, t), path.join(box, t));
    good ??= pack(release(fs.mkdtempSync(path.join(os.tmpdir(), "orq-web-rel-"))));
    writeEnv(path.join(root, "etc/orqestra-web/env"), `ORQESTRA_SUPABASE_URL=${COM}\nORQESTRA_SUPABASE_PUBLISHABLE_KEY=sb_publishable_test\nORQESTRA_WEB_ADMIN=0\n`);
    writeEnv(path.join(root, "etc/orqestra-web/staging.env"), `ORQESTRA_SUPABASE_URL=${COM}\nORQESTRA_SUPABASE_PUBLISHABLE_KEY=sb_publishable_test\nORQESTRA_WEB_ADMIN=0\n`);
    if (AS_ROOT) execFileSync("chown", ["-R", "65534:65534", box]);
  });
  afterEach(() => {
    for (const f of fs.existsSync(mock) ? fs.readdirSync(mock).filter((f) => f.startsWith("pid-")) : []) {
      try { process.kill(Number(fs.readFileSync(path.join(mock, f), "utf8"))); } catch { /* already gone */ }
    }
    fs.rmSync(box, { recursive: true, force: true });
  });

  it("deploys staging: start test, switch, and the new release answers with its version; production is untouched", () => {
    install("staging", "gh-0ld0001");
    const r = tool(["deploy", "staging", "gh-abcdef1"], good);
    expect(r.out).toContain("acceptance checks pass before the switch");
    expect(r.out).toContain("deployed gh-abcdef1");
    expect(r.code).toBe(0);
    expect(version(8812)).toBe("gh-abcdef1");
    expect(fs.readFileSync(path.join(root, "opt/orqestra-web-staging.prev/version.txt"), "utf8").trim()).toBe("gh-0ld0001");
    expect(log()).toContain("-p 127.0.0.1:8813:8080");
    expect(log()).not.toMatch(/restart orqestra-web(\s|$)/);
    expect(has("opt/orqestra-web")).toBe(false);
  }, 120_000);

  it("production: admin panel on its own port, rollback goes back and a second rollback goes forward again", () => {
    install("production", "gh-1111111");
    fs.writeFileSync(path.join(mock, "admin-enabled"), "");
    expect(tool(["deploy", "production", "gh-2222222"], good).code).toBe(0);
    expect(version(8810)).toBe("gh-2222222");
    expect(version(8811)).toBe("gh-2222222");
    const back = tool(["rollback", "production"]);
    expect(back.out).toContain("rolled back; acceptance checks pass");
    expect(version(8810)).toBe("gh-1111111");
    expect(tool(["rollback", "production"]).code).toBe(0);
    expect(version(8810)).toBe("gh-2222222");
    const status = tool(["status", "production"]);
    expect(status.out).toContain("release: gh-2222222");
    expect(status.out).toContain("acceptance checks: pass");
  }, 120_000);

  it("a release that does not start is refused before the switch; the running one stays", () => {
    install("production", "gh-1111111");
    tool(["rollback", "production"]); // no previous: refused, nothing changes
    expect(tool(["status", "production"]).out).toContain("release: gh-1111111");
    const broken = pack(release(fs.mkdtempSync(path.join(os.tmpdir(), "orq-web-bad-")), { broken: true }));
    const r = tool(["deploy", "production", "gh-badbad1"], broken);
    expect(r.code).toBe(1);
    expect(r.out).toContain("nothing was changed");
    expect(fs.readFileSync(path.join(root, "opt/orqestra-web/version.txt"), "utf8").trim()).toBe("gh-1111111");
    expect(has("opt/orqestra-web.new")).toBe(false);
    expect(log()).not.toContain("systemctl restart orqestra-web\n");
  }, 120_000);

  it("a release that fails after the switch is rolled back automatically", () => {
    install("production", "gh-1111111");
    tool(["status", "production"]);
    fs.writeFileSync(path.join(mock, "fail-version"), "gh-3333333");
    const r = tool(["deploy", "production", "gh-3333333"], good);
    expect(r.code).toBe(1);
    expect(r.out).toContain("failed and was rolled back");
    expect(r.out).toContain("previous release (gh-1111111) answers again");
    expect(version(8810)).toBe("gh-1111111");
  }, 120_000);

  it("refuses bad bundles, wrong settings and bad arguments", () => {
    install("staging", "gh-0ld0001");
    const dir = release(fs.mkdtempSync(path.join(os.tmpdir(), "orq-web-odd-")));
    fs.mkdirSync(path.join(dir, "deploy"));
    fs.writeFileSync(path.join(dir, "deploy/run.sh"), "echo hi");
    expect(tool(["deploy", "staging", "gh-abcdef1"], pack(dir, ["server.mjs", "src/server", "dist", "site", "admin", "deploy"])).out).toContain("unexpected path");
    fs.symlinkSync("/etc/passwd", path.join(dir, "site/link"));
    expect(tool(["deploy", "staging", "gh-abcdef1"], pack(dir)).out).toContain("not a file or folder");
    fs.rmSync(path.join(dir, "site/link"));
    fs.rmSync(path.join(dir, "dist/index.html"));
    expect(tool(["deploy", "staging", "gh-abcdef1"], pack(dir)).out).toContain("no dist/index.html");
    expect(tool(["deploy", "staging", "gh-abcdef1"], Buffer.from("not a tarball")).code).toBe(2);
    expect(tool(["deploy", "staging", "main"], good).out).toContain("gh-<commit>");
    expect(tool(["deploy", "dev", "gh-abcdef1"], good).code).toBe(2);
    fs.appendFileSync(path.join(root, "etc/orqestra-web/staging.env"), "ORQESTRA_WEB_ADMIN=1\n");
    expect(tool(["deploy", "staging", "gh-abcdef1"], good).out).toContain("must not switch on the admin panel");
    fs.writeFileSync(path.join(root, "etc/orqestra-web/staging.env"), "ORQESTRA_SUPABASE_URL=https://wlwspolislzdkdqukdfd.supabase.co\nORQESTRA_SUPABASE_PUBLISHABLE_KEY=sb_publishable_x\n");
    expect(tool(["deploy", "staging", "gh-abcdef1"], good).out).toContain("is not Commercial");
    fs.writeFileSync(path.join(root, "etc/orqestra-web/staging.env"), `ORQESTRA_SUPABASE_URL=${COM}\nSUPABASE_SERVICE_ROLE_KEY=x\n`);
    expect(tool(["deploy", "staging", "gh-abcdef1"], good).out).toContain("holds a secret key");
    expect(fs.readFileSync(path.join(root, "opt/orqestra-web-staging/version.txt"), "utf8").trim()).toBe("gh-0ld0001");
  }, 120_000);

  it("the SSH forced command refuses anything but its own user and the three commands", () => {
    const ssh = (env, cmd) => run("orqestra-web-ssh", [env], { env: { SSH_ORIGINAL_COMMAND: cmd } });
    expect(ssh("dev", "status").out).toContain("no environment");
    expect(ssh("staging", "status").out).toContain("wrong user");
    expect(ssh("production", "deploy gh-abcdef1").out).toContain("wrong user");
  });
});
