// The worker's CI deploy tools (deploy/orqestra-worker-ci and deploy/orqestra-worker-ssh) with stand-ins for the
// release installer and the machine checks. The CI tool honours ORQ_WORKER_CI_BIN only when it does not run as root;
// when these tests run as root (a container), it is started as "nobody". Linux only.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const DEPLOY = path.join(__dirname, "..", "deploy");
const AS_ROOT = process.getuid?.() === 0;
const VERSION = "gh-20261217-101500-abcdef123456";

describe.skipIf(process.platform !== "linux")("worker CI deploy tools", () => {
  let box = "";
  beforeEach(() => {
    box = fs.mkdtempSync(path.join(os.tmpdir(), "orq-worker-ci-"));
    fs.mkdirSync(path.join(box, "bin"));
    fs.mkdirSync(path.join(box, "tmp"));
    for (const t of ["orqestra-worker-ci", "orqestra-worker-ssh"]) fs.copyFileSync(path.join(DEPLOY, t), path.join(box, t));
    // The installer stand-in records its arguments and keeps a copy of the file it was given.
    fs.writeFileSync(path.join(box, "bin/orqestra-install-release"), `#!/bin/bash\necho "install-release $*" >> "${box}/log"\n[ "$1" = install ] && cp "$2" "${box}/installed.cjs"\nexit 0\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(box, "bin/orqestra-verify"), `#!/bin/bash\necho "verify $*" >> "${box}/log"\nexit 0\n`, { mode: 0o755 });
    fs.chmodSync(box, 0o777);
    if (AS_ROOT) execFileSync("chown", ["-R", "65534:65534", box]);
  });
  afterEach(() => fs.rmSync(box, { recursive: true, force: true }));

  const run = (tool: string, args: string[], input = "", env: Record<string, string> = {}) => {
    const cmd = AS_ROOT ? "setpriv" : path.join(box, tool);
    const argv = AS_ROOT ? ["--reuid=65534", "--regid=65534", "--clear-groups", path.join(box, tool), ...args] : args;
    const r = spawnSync(cmd, argv, { input, encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ORQ_WORKER_CI_BIN: path.join(box, "bin"), ORQ_WORKER_CI_TMP: path.join(box, "tmp"), ...env } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const log = () => (fs.existsSync(path.join(box, "log")) ? fs.readFileSync(path.join(box, "log"), "utf8") : "");
  const body = "module.exports = 'worker';\n".repeat(100);
  const sum = crypto.createHash("sha256").update(body).digest("hex");

  it("installs exactly the uploaded worker with its checksum, and removes the upload", () => {
    const r = run("orqestra-worker-ci", ["deploy", VERSION, sum], body);
    expect(r.code).toBe(0);
    expect(log()).toMatch(new RegExp(`^install-release install \\S+ ${sum} ${VERSION}\\n$`));
    expect(fs.readFileSync(path.join(box, "installed.cjs"), "utf8")).toBe(body);
    expect(fs.readdirSync(path.join(box, "tmp"))).toEqual([]);
  });

  it("refuses an upload that does not match its checksum, a bad version or an empty upload", () => {
    expect(run("orqestra-worker-ci", ["deploy", VERSION, "0".repeat(64)], body).out).toContain("does not match");
    expect(run("orqestra-worker-ci", ["deploy", "../../etc", sum], body).out).toContain("bad version");
    expect(run("orqestra-worker-ci", ["deploy", VERSION, "abc"], body).out).toContain("bad checksum");
    expect(run("orqestra-worker-ci", ["deploy", VERSION, sum], "").out).toContain("empty upload");
    expect(log()).toBe("");
  });

  it("passes rollback, status and verify on, and refuses anything else", () => {
    for (const a of ["rollback", "status", "verify"]) expect(run("orqestra-worker-ci", [a]).code).toBe(0);
    expect(log()).toBe("install-release rollback\ninstall-release status\nverify \n");
    // With previews configured, the checks include them.
    fs.writeFileSync(path.join(box, "worker.env"), "ORQ_WORKER_ID=do-fra1-1\nORQ_PREVIEW_DOMAIN=orqestra-sites.se\n", { mode: 0o644 });
    expect(run("orqestra-worker-ci", ["verify"], "", { ORQ_WORKER_ENV: path.join(box, "worker.env") }).code).toBe(0);
    expect(log().endsWith("verify --previews\n")).toBe(true);
    expect(run("orqestra-worker-ci", ["rm", "-rf"]).code).toBe(2);
    expect(run("orqestra-worker-ci", ["status", "extra"]).code).toBe(2);
  });

  it("the forced command only works for the deploy user", () => {
    const r = run("orqestra-worker-ssh", [], "", { SSH_ORIGINAL_COMMAND: "status" });
    expect(r.code).toBe(2);
    expect(r.out).toContain("wrong user");
  });
});
