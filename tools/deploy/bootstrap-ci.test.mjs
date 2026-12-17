// bootstrap-ci.sh stops before any key or machine is touched when a deploy environment can be used by another branch
// than main, when a production environment has no required reviewer, or when a deploy secret sits at repository level.
// gh and ssh are stand-ins: gh answers from a state file the way GitHub's API does, and ssh only records that it ran.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
if (a[0] === "secret") { fs.appendFileSync(process.env.STUB_LOG, "secret " + a[2] + "\\n"); process.exit(0); }
process.stderr.write("stub gh: unexpected " + a.join(" ") + "\\n"); process.exit(1);
`;

describe.skipIf(process.platform === "win32")("bootstrap-ci.sh guards the deploy secrets", () => {
  let box = "";
  beforeEach(() => {
    box = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bootstrap-"));
    fs.mkdirSync(path.join(box, "bin"));
    fs.writeFileSync(path.join(box, "bin/gh"), GH, { mode: 0o755 });
    fs.writeFileSync(path.join(box, "bin/ssh"), `#!/bin/sh\necho "ssh $*" >> "$STUB_LOG"\nexit 0\n`, { mode: 0o755 });
  });
  afterEach(() => fs.rmSync(box, { recursive: true, force: true }));

  const run = (state, mode = "--github") => {
    fs.writeFileSync(path.join(box, "state.json"), JSON.stringify({ envs: {}, repoSecrets: [], ...state }));
    fs.writeFileSync(path.join(box, "log"), "");
    const r = spawnSync("bash", [SCRIPT, ...(mode ? [mode] : [])], {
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
});
