// --console (no SSH) stores the private keys only through gh's standard input and prints only public keys, and
// --known-hosts stores only a host key line for the right machine.
// bootstrap-ci.sh stops before any key or machine is touched when a deploy environment can be used by another branch
// than main, when a production environment has no required reviewer, or when a deploy secret sits at repository level.
// gh and ssh are stand-ins: gh answers from a state file the way GitHub's API does, and ssh only records that it ran.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "tools/deploy/bootstrap-ci.sh");

// GitHub as far as the script asks: environments with their branch rules and reviewers, and repository secrets.
const GH = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.STUB_STATE;
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const a = process.argv.slice(2);
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const jq = a.includes("--jq") ? a[a.indexOf("--jq") + 1] : "";
const url = a.find((x) => x.startsWith("repos/") || x === "user") || "";
const env = (url.match(/environments\\/([^/]+)/) || [])[1];
const e = env && (s.envs[env] ??= { pb: false, cbp: false, rules: [], reviewers: 0 });
const out = (v) => { process.stdout.write(String(v) + "\\n"); process.exit(0); };
if (url === "user") out(42);
if (/^repos\\/[^/]+\\/[^/]+$/.test(url)) out("true");
if (url.endsWith("/actions/secrets")) out(s.repoSecrets.join("\\n"));
if (a.includes("PUT")) {
  const body = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!s.ignorePut) { e.pb = body.deployment_branch_policy.protected_branches; e.cbp = body.deployment_branch_policy.custom_branch_policies; e.reviewers = body.reviewers.length; }
  save(); process.exit(0);
}
if (url.endsWith("/deployment-branch-policies")) {
  if (a.includes("POST")) { e.rules.push({ type: "branch", name: "main" }); save(); process.exit(0); }
  if (jq.includes("sort")) out(e.rules.map((r) => r.type + ":" + r.name).sort().join(","));
  out(e.rules.map((r) => r.name).join("\\n"));
}
if (env && jq.includes("protected_branches")) out(e.pb + " " + e.cbp);
if (env && jq.includes("required_reviewers")) out(e.reviewers);
if (a[0] === "secret") {
  const envName = a.includes("--env") ? a[a.indexOf("--env") + 1] : "-";
  const value = a.includes("--body") ? "body " + a[a.indexOf("--body") + 1] : (/PRIVATE KEY/.test(fs.readFileSync(0, "utf8")) ? "stdin private key" : "stdin other");
  fs.appendFileSync(process.env.STUB_LOG, "secret " + a[2] + " " + envName + " " + value + "\\n"); process.exit(0);
}
process.stderr.write("stub gh: unexpected " + a.join(" ") + "\\n"); process.exit(1);
`;

describe.skipIf(process.platform === "win32")("bootstrap-ci.sh guards the deploy secrets", () => {
  let box = "";
  beforeEach(() => {
    box = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bootstrap-"));
    fs.mkdirSync(path.join(box, "bin"));
    fs.writeFileSync(path.join(box, "bin/gh"), GH, { mode: 0o755 });
    fs.writeFileSync(path.join(box, "bin/ssh"), `#!/bin/sh\necho "ssh $*" >> "$STUB_LOG"\nexit 0\n`, { mode: 0o755 });
    // The real git, except that main is already up to date (no network in the test).
    const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    fs.writeFileSync(path.join(box, "bin/git"), `#!/bin/sh
[ "$1" = fetch ] && exit 0
[ "$1 $2" = "rev-parse origin/main" ] && exec "${git}" rev-parse HEAD
exec "${git}" "$@"
`, { mode: 0o755 });
  });
  afterEach(() => fs.rmSync(box, { recursive: true, force: true }));

  const run = (state, mode = "--github", extra = []) => {
    fs.writeFileSync(path.join(box, "state.json"), JSON.stringify({ envs: {}, repoSecrets: [], ...state }));
    fs.writeFileSync(path.join(box, "log"), "");
    const r = spawnSync("bash", [SCRIPT, ...(mode ? [mode] : []), ...extra], {
      cwd: ROOT, encoding: "utf8",
      env: { ...process.env, PATH: `${path.join(box, "bin")}:${process.env.PATH}`, STUB_STATE: path.join(box, "state.json"), STUB_LOG: path.join(box, "log") },
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, log: fs.readFileSync(path.join(box, "log"), "utf8"), state: JSON.parse(fs.readFileSync(path.join(box, "state.json"), "utf8")) };
  };
  const main = () => ({ pb: false, cbp: true, rules: [{ type: "branch", name: "main" }], reviewers: 1 });

  it("sets up only-main environments with a required reviewer on production, and passes", () => {
    const r = run({});
    expect(r.out).toContain("Done (GitHub only)");
    expect(r.code).toBe(0);
    expect(r.state.envs["web-staging"]).toMatchObject({ cbp: true, pb: false, reviewers: 0 });
    for (const e of ["web-production", "worker-production", "supabase-commercial"]) expect(r.state.envs[e]).toMatchObject({ cbp: true, pb: false, reviewers: 1 });
  });

  it("stops when another branch may use a deploy environment, before any key or machine", () => {
    const envs = { "web-staging": main(), "web-production": { ...main(), rules: [{ type: "branch", name: "main" }, { type: "branch", name: "release/*" }] }, "worker-production": main(), "supabase-commercial": main() };
    const r = run({ envs }, "");
    expect(r.code).toBe(1);
    expect(r.out).toContain("web-production may be used by more than main");
    expect(r.log).toBe("");
  });

  it("stops on a tag rule too", () => {
    const r = run({ envs: { "web-staging": { ...main(), rules: [{ type: "branch", name: "main" }, { type: "tag", name: "v*" }] } } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("web-staging may be used by more than main");
  });

  it("stops when the branch rule could not be set (protected branches instead of only main)", () => {
    const envs = { "web-staging": { ...main(), pb: true, cbp: false } };
    const r = run({ envs, ignorePut: true });
    expect(r.code).toBe(1);
    expect(r.out).toContain("web-staging does not use a custom branch rule");
  });

  it("stops when production has no required reviewer", () => {
    const envs = { "web-staging": main(), "web-production": main(), "worker-production": { ...main(), reviewers: 0 }, "supabase-commercial": main() };
    const r = run({ envs, ignorePut: true });
    expect(r.code).toBe(1);
    expect(r.out).toContain("worker-production has no required reviewer");
  });

  it("stops when a deploy secret is a repository secret, readable from every branch", () => {
    const r = run({ repoSecrets: ["OTHER", "WORKER_DEPLOY_KEY"] }, "");
    expect(r.code).toBe(1);
    expect(r.out).toContain("WORKER_DEPLOY_KEY is a repository secret");
    expect(r.log).toBe("");
  });

  const hasKeygen = spawnSync("sh", ["-c", "command -v ssh-keygen"]).status === 0;
  it.skipIf(!hasKeygen)("--console: private keys only through gh's standard input, only public keys on screen, no SSH", () => {
    const r = run({ envs: { "web-staging": main(), "web-production": main(), "worker-production": main(), "supabase-commercial": main() } }, "--console");
    expect(r.code, r.out).toBe(0);
    expect(r.log).not.toContain("ssh ");
    expect(r.log).toContain("secret WEB_DEPLOY_KEY web-staging stdin private key");
    expect(r.log).toContain("secret WEB_DEPLOY_KEY web-production stdin private key");
    expect(r.log).toContain("secret WORKER_DEPLOY_KEY worker-production stdin private key");
    expect(r.out).not.toMatch(/PRIVATE KEY|BEGIN OPENSSH/);
    const sum = crypto.createHash("sha256").update(fs.readFileSync(path.join(ROOT, "tools/deploy/console-bootstrap.sh"))).digest("hex");
    expect(r.out).toContain(`echo '${sum}  /root/orq-bootstrap.sh' | sha256sum -c`);
    expect(r.out).toMatch(/orq-bootstrap\.sh [0-9a-f]{40} worker 'ssh-ed25519 \S+ orqestra-worker-deploy'$/m);
    expect(r.out).toMatch(/orq-bootstrap\.sh [0-9a-f]{40} web 'ssh-ed25519 \S+ orqestra-web-staging-deploy' 'ssh-ed25519 \S+ orqestra-web-production-deploy'$/m);
  });

  it.skipIf(!hasKeygen)("--console web leaves the worker's key alone", () => {
    const r = run({ envs: { "web-staging": main(), "web-production": main(), "worker-production": main(), "supabase-commercial": main() } }, "--console", ["web"]);
    expect(r.code, r.out).toBe(0);
    expect(r.log).toBe("secret WEB_DEPLOY_KEY web-staging stdin private key\nsecret WEB_DEPLOY_KEY web-production stdin private key\n");
    expect(r.out).not.toMatch(/PRIVATE KEY| worker 'ssh-ed25519/);
    expect(r.out).toMatch(/ web 'ssh-ed25519 \S+ orqestra-web-staging-deploy' 'ssh-ed25519 \S+ orqestra-web-production-deploy'$/m);
  });

  it("--console stops before any key when a deploy secret is a repository secret", () => {
    const r = run({ repoSecrets: ["WEB_DEPLOY_KEY"] }, "--console");
    expect(r.code).toBe(1);
    expect(r.log).toBe("");
  });

  const hostLine = (ip) => `${ip} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${"x".repeat(43)}`;
  it("--known-hosts stores the web line in both web environments", () => {
    const r = run({}, "--known-hosts", ["web", hostLine("201.79.3.175")]);
    expect(r.code, r.out).toBe(0);
    expect(r.log).toBe(`secret WEB_KNOWN_HOSTS web-staging body ${hostLine("201.79.3.175")}\nsecret WEB_KNOWN_HOSTS web-production body ${hostLine("201.79.3.175")}\n`);
  });

  it("--known-hosts refuses another machine's line, a private key or a missing role", () => {
    for (const extra of [["worker", hostLine("201.79.3.175")], ["web", "-----BEGIN OPENSSH PRIVATE KEY-----"], ["both", hostLine("201.79.3.175")]]) {
      const r = run({}, "--known-hosts", extra);
      expect(r.code).toBe(1);
      expect(r.log).toBe("");
    }
  });
});
