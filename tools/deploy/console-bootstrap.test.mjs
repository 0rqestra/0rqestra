// console-bootstrap.sh (the SSH-free bootstrap in DigitalOcean's console): it refuses the wrong machine and a script
// that differs from the pinned commit before anything changes, and on the right machine it runs the reviewed setup-ci.sh
// with a key made here, shows each private key and host line once, and leaves no private key behind.
// id, curl and the repository's own server scripts are stand-ins; ssh-keygen is real.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "tools/deploy/console-bootstrap.sh");
const COMMIT = "a".repeat(40);

const hasKeygen = spawnSync("sh", ["-c", "command -v ssh-keygen"]).status === 0;
let dir;
let bin;
let repoTar;

// A fake repository at COMMIT: this script itself, and setup-ci.sh / verify-server.sh that only record what they got.
const makeRepo = (scriptBody) => {
  const src = path.join(dir, "src", "0rqestra-x");
  for (const d of ["tools/deploy", "apps/cloud/deploy", "apps/web/deploy"]) fs.mkdirSync(path.join(src, d), { recursive: true });
  fs.writeFileSync(path.join(src, "tools/deploy/console-bootstrap.sh"), scriptBody);
  fs.writeFileSync(path.join(src, "apps/cloud/deploy/setup-ci.sh"), `echo "worker=$WORKER_DEPLOY_PUBKEY" >> "${dir}/setup.log"\n`);
  fs.writeFileSync(path.join(src, "apps/cloud/deploy/verify-server.sh"), `echo "PASS checks"\n`);
  fs.writeFileSync(path.join(src, "apps/web/deploy/setup-ci.sh"), `echo "staging=$STAGING_DEPLOY_PUBKEY production=$PRODUCTION_DEPLOY_PUBKEY" >> "${dir}/setup.log"\n`);
  repoTar = path.join(dir, "repo.tar.gz");
  spawnSync("tar", ["-czf", repoTar, "-C", path.join(dir, "src"), "0rqestra-x"]);
};

const run = (role, { ip, input = "y\n\n\n\n\n\n" } = {}) => {
  const copy = path.join(dir, "orq-bootstrap.sh");
  fs.copyFileSync(SCRIPT, copy);
  return spawnSync("bash", [copy, COMMIT, role], {
    input,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TERM: "dumb",
      STUB_IP: ip,
      STUB_TAR: repoTar,
      ORQ_WORK_BASE: dir,
      ORQ_HOST_KEY: path.join(dir, "host.pub"),
    },
  });
};

beforeEach(() => {
  if (process.platform !== "linux") return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-bootstrap-"));
  bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "clear"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh
for a in "$@"; do case "$a" in
  *169.254.169.254*) printf '%s' "$STUB_IP"; exit 0 ;;
  https://codeload.github.com/SEASTICK/0rqestra/tar.gz/${COMMIT}) cat "$STUB_TAR"; exit 0 ;;
esac; done
echo "unexpected curl $*" >&2; exit 22
`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "host.pub"), "ssh-ed25519 AAAAC3NzaHOSTKEY root@worker\n");
  makeRepo(fs.readFileSync(SCRIPT, "utf8"));
});
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

// The script runs on the Linux droplets only; the stand-ins and /dev/shm are Linux too.
describe.skipIf(process.platform !== "linux")("console-bootstrap.sh", () => {
  it("refuses a bad commit or role", () => {
    for (const args of [["main", "worker"], [COMMIT, "both"], [COMMIT]]) {
      const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8" });
      expect(r.status).toBe(2);
    }
  });

  it("stops on the wrong machine before downloading or changing anything", () => {
    const r = run("worker", { ip: "201.79.3.175" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/not 161\.35\.194\.152 \(worker\)\. Nothing was changed/);
    expect(fs.existsSync(path.join(dir, "setup.log"))).toBe(false);
  });

  it("stops when the script is not the one in the pinned commit", () => {
    makeRepo("#!/bin/sh\necho other\n");
    const r = run("worker", { ip: "161.35.194.152" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/differs from the one in/);
    expect(fs.existsSync(path.join(dir, "setup.log"))).toBe(false);
  });

  it("stops before any change when the answer is not yes", () => {
    const r = run("worker", { ip: "161.35.194.152", input: "n\n" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/stopped before any change/);
    expect(fs.existsSync(path.join(dir, "setup.log"))).toBe(false);
  });

  it.skipIf(!hasKeygen)("worker: sets up the deploy user with a fresh key, shows the key and host line once, keeps no key", () => {
    const before = new Set(fs.readdirSync("/dev/shm").filter((n) => n.startsWith("orqestra-keys.")));
    const r = run("worker", { ip: "161.35.194.152" });
    expect(r.status, r.stderr).toBe(0);
    const log = fs.readFileSync(path.join(dir, "setup.log"), "utf8");
    expect(log).toMatch(/^worker=ssh-ed25519 [A-Za-z0-9+/=]+ orqestra-worker-deploy$/m);
    expect(r.stdout).toContain("Environments → worker-production");
    expect(r.stdout.match(/BEGIN OPENSSH PRIVATE KEY/g)).toHaveLength(1);
    expect(r.stdout).toContain("161.35.194.152 ssh-ed25519 AAAAC3NzaHOSTKEY");
    const after = fs.readdirSync("/dev/shm").filter((n) => n.startsWith("orqestra-keys.") && !before.has(n));
    expect(after).toEqual([]);
    expect(fs.readdirSync(dir).filter((n) => n.startsWith("orqestra-bootstrap."))).toEqual([]);
  });
});
