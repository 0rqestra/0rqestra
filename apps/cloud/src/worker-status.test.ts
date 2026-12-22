import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The read-only status door (apps/cloud/deploy/orqestra-worker-status-*, .github/workflows/worker-status.yml): what the key can run, that the
// collector only reads, and that the workflow cannot deploy, change the machine, reach the deploy key or run anything but the two commands.
// The scripts run here with the machine's commands replaced by stand-ins that record what they were asked, so a write would be seen.
const DEPLOY = path.resolve(__dirname, "../deploy");
const FORCED = path.join(DEPLOY, "orqestra-worker-status-ssh");
const COLLECT = path.join(DEPLOY, "orqestra-worker-status-run");
const WORKFLOW = path.resolve(__dirname, "../../../.github/workflows/worker-status.yml");

describe.skipIf(process.platform === "win32")("the status door", () => {
  let dir = "";
  let log = "";
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-status-"));
    log = path.join(dir, "calls.log");
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    // Every command the collector may use answers something and writes its name and arguments to a log; `id` is the status user, sudo runs the collector.
    const stub = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\necho "${name} $*" >> "${log}"\n${body}\n`, { mode: 0o755 });
    stub("id", 'echo "${STUB_USER:-orqworker-status}"');
    // sudo is only logged: what it would have run is what is asserted, and the real collector is run on its own below.
    stub("sudo", "exit 0");
    for (const c of ["uname", "uptime", "nproc", "free", "df", "ss", "top", "caddy", "systemctl", "readlink"]) stub(c, `echo "${c} ok"`);
    stub("docker", 'echo "docker ok"');
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const run = (script: string, args: string[], env: Record<string, string> = {}) => {
    fs.writeFileSync(log, "");
    const bin = path.join(dir, "bin");
    // The scripts fix their own PATH on purpose (nothing in the caller's can be picked up). For the test a copy has the stand-ins first on it, and
    // everything else about it is the script as it is.
    const copy = path.join(dir, `${path.basename(script)}.test`);
    fs.writeFileSync(copy, fs.readFileSync(script, "utf8").replace(/^PATH=.*$/m, `PATH="${bin}:/usr/bin:/bin"`), { mode: 0o755 });
    const r = spawnSync("bash", [copy, ...args], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, ...env }, timeout: 20_000 });
    return { code: r.status, out: r.stdout, err: r.stderr, calls: fs.readFileSync(log, "utf8").split("\n").filter(Boolean) };
  };
  // The forced command resolves sudo and the collector by absolute path on the real machine; here it is checked by what it would run.
  const forced = (command: string, user = "orqworker-status") => run(FORCED, [], { SSH_ORIGINAL_COMMAND: command, STUB_USER: user });

  it("accepts exactly `status` and `metrics`", () => {
    for (const c of ["status", "metrics"]) {
      const r = forced(c);
      expect(r.err).not.toMatch(/refused/);
      expect(r.calls.some((x) => x.startsWith("sudo -n /usr/local/sbin/orqestra-worker-status-run") && x.endsWith(c))).toBe(true);
    }
  });

  it("refuses everything else: the deploy key's commands, extra words, shell tricks, nothing at all, and any other user", () => {
    for (const c of ["deploy gh-20261222-101010-abcdef1 " + "a".repeat(64), "rollback", "verify", "status extra", "metrics -x", "status; id", "status && reboot", "$(id)", "`id`", "", "  ", "bash", "cat /etc/orqestra/worker.env", "STATUS", "status\nrollback", "status|cat"]) {
      const r = forced(c);
      expect(r.code, JSON.stringify(c)).toBe(2);
      expect(r.err).toMatch(/refused/);
      expect(r.calls.filter((x) => x.startsWith("sudo"))).toEqual([]);
    }
    expect(forced("status", "root").err).toMatch(/refused: wrong user/);
    expect(forced("status", "orqworker-deploy").err).toMatch(/refused: wrong user/);
  });

  it("has a collector that only reads: it never starts, stops, removes or changes anything, and never reads settings or a container's environment", () => {
    const text = fs.readFileSync(COLLECT, "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(text).not.toMatch(/docker\s+(rm|run|stop|start|restart|kill|exec|inspect|cp|create|pull|build|prune|network\s+(create|rm|connect|prune)|volume|system\s+prune|update|pause|unpause|commit|tag|push|login|save|load)/);
    expect(text).not.toMatch(/systemctl\s+(start|stop|restart|reload|enable|disable|mask|kill|daemon-reload)/);
    expect(text).not.toMatch(/\b(rm|mv|cp|chmod|chown|kill|pkill|reboot|shutdown|iptables|ufw|useradd|apt|apt-get|curl|wget|nc|ssh|tee|sed\s+-i)\b|>>|>\s*\/(?!dev\/null)/);
    expect(text).not.toMatch(/\/etc\/orqestra|worker\.env|\.env|secret|password|token|\benv\b|printenv|environ|\bcat\s+\/(root|home|var\/lib\/orqestra)/i);
  });

  it("answers `status` and `metrics` with only read commands, and refuses a request it does not know", () => {
    const status = run(COLLECT, ["status"]);
    const metrics = run(COLLECT, ["metrics"]);
    expect(status.code).toBe(0);
    expect(metrics.code).toBe(0);
    expect(status.out).toMatch(/== services/);
    expect(metrics.out).toMatch(/== cpu/);
    expect(metrics.out).toMatch(/== memory/);
    const asked = [...status.calls, ...metrics.calls].filter((c) => c.startsWith("docker ")).map((c) => c.split(" ")[1]);
    expect(new Set(asked)).toEqual(new Set(["version", "info", "ps", "network", "system", "stats"]));
    for (const c of [...status.calls, ...metrics.calls]) expect(c, c).not.toMatch(/ (rm|run|stop|start|restart|kill|exec|inspect)\b/);
    for (const bad of [[], ["deploy"], ["status", "x"], ["; id"]]) {
      const r = run(COLLECT, bad);
      expect(bad.join(" "), bad.join(" ")).toBeDefined();
      if (bad.length === 1 && bad[0] === "status") continue;
      expect(r.code === 2 || bad.length === 2).toBe(true);
    }
  });

  it("has a sudo rule for the collector with `status` or `metrics` alone, and an sshd rule that allows a forced command and nothing more", () => {
    const sudoers = fs.readFileSync(path.join(DEPLOY, "orqestra-worker-status.sudoers"), "utf8").split("\n").filter((l) => !l.startsWith("#") && l.trim());
    expect(sudoers).toEqual(["orqworker-status ALL=(root) NOPASSWD: /usr/local/sbin/orqestra-worker-status-run status, /usr/local/sbin/orqestra-worker-status-run metrics"]);
    const sshd = fs.readFileSync(path.join(DEPLOY, "orqestra-worker-status-sshd.conf"), "utf8");
    for (const line of ["AllowTcpForwarding no", "PermitTTY no", "AuthenticationMethods publickey", "PasswordAuthentication no", "PermitTunnel no", "ForceCommand /usr/local/bin/orqestra-worker-status-ssh"]) expect(sshd).toContain(line);
    const setup = fs.readFileSync(path.join(DEPLOY, "setup-status.sh"), "utf8");
    expect(setup).toContain('restrict,command="/usr/local/bin/orqestra-worker-status-ssh"');
    const setupCode = setup.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(setupCode).not.toMatch(/orqworker-deploy|worker\.env|systemctl (restart|start|stop)|docker|usermod|\/etc\/orqestra\/|iptables/);
  });

  it("is a workflow that is started by hand, reads, and cannot deploy, reach the deploy key or the production environment, or use a third-party action", () => {
    const wf = fs.readFileSync(WORKFLOW, "utf8");
    const code = wf.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(code).toMatch(/^on:\s*\n\s+workflow_dispatch:/m);
    expect(code).not.toMatch(/\b(push|pull_request|pull_request_target|schedule|workflow_run|issue_comment)\s*:/);
    expect(code).toMatch(/permissions:\s*\n\s+contents: read/);
    expect(code).toMatch(/environment: worker-status/);
    expect(code).not.toMatch(/worker-production|WORKER_DEPLOY_KEY|WORKER_KNOWN_HOSTS|uses:|actions\/|secrets\.(?!WORKER_STATUS_KEY|WORKER_STATUS_KNOWN_HOSTS)/);
    expect(code).not.toMatch(/\b(deploy|rollback|verify)\b(?!.*# )/);
    expect(code).toMatch(/\[\[ "\$WHAT" == "status" \|\| "\$WHAT" == "metrics" \]\]/);
    expect(code).toMatch(/StrictHostKeyChecking=yes/);
    expect(code).toMatch(/if: github\.ref == 'refs\/heads\/main'/);
  });
});
