// .github/scripts/deploy-key.sh: a deploy key that went through a copy (Windows line ends, indented lines, lines joined
// by spaces) still works, and a broken one stops before any connection with its shape described, never its content.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LIB = path.join(ROOT, ".github/scripts/deploy-key.sh");
const hasKeygen = spawnSync("sh", ["-c", "command -v ssh-keygen"]).status === 0;
let dir;
let key;

const write = (value) => {
  const out = path.join(dir, `k-${Math.random().toString(36).slice(2)}`);
  const r = spawnSync("bash", ["-c", `. "${LIB}"; write_key "${out}"`], { encoding: "utf8", env: { ...process.env, KEY: value } });
  return { ...r, file: out };
};

beforeAll(() => {
  if (!hasKeygen) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-key-"));
  spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "orqestra-web-staging-deploy", "-f", path.join(dir, "orig")]);
  key = fs.readFileSync(path.join(dir, "orig"), "utf8").trim();
});
afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

describe.skipIf(process.platform === "win32" || !hasKeygen)("deploy-key.sh", () => {
  const lines = () => key.split("\n");
  it.each([
    ["as stored", () => key],
    ["with Windows line ends", () => lines().join("\r\n") + "\r\n"],
    ["with indented lines and blank lines", () => lines().map((l) => `   ${l}  `).join("\n\n")],
    ["with its lines joined by spaces", () => lines().join(" ")],
    ["without its BEGIN and END lines (only the body copied)", () => lines().slice(1, -1).join("\n")],
    ["without BEGIN and END, with Windows line ends", () => lines().slice(1, -1).join("\r\n")],
  ])("works %s, and names the key by its public fingerprint", (_, value) => {
    const r = write(value());
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^deploy key: 256 SHA256:\S+ orqestra-web-staging-deploy \(ED25519\)$/m);
    expect(fs.readFileSync(r.file, "utf8")).toBe(`${key}\n`);
  });

  it("does not frame something that is not an OpenSSH key body", () => {
    const r = write("c29tZXRoaW5nIGVsc2U=\nAAAA");
    expect(r.status).not.toBe(0);
    expect(r.stdout).toMatch(/BEGIN line: no, END line: no/);
  });

  it("stops on a broken key and describes it without any of its content", () => {
    const broken = lines().filter((_, i) => i !== 2).join("\r\n");
    const r = write(broken);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toMatch(/not a readable private key \(it has \d+ lines, \d+ carriage returns; BEGIN line: yes, END line: yes\)\. Nothing was sent/);
    for (const l of lines().slice(1, -1)) expect(r.stdout + r.stderr).not.toContain(l.slice(0, 16));
  });
});
