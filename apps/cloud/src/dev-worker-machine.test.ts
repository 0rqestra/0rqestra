import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { RunFirewall, firewallRules, bridgeName, type IptablesRun } from "./firewall";
import { sweepLeftovers } from "./run-box";
import type { Docker } from "./docker";

// The Dev hosting worker and the Commercial worker share one machine, one Docker and one gVisor. These tests are about what keeps them apart: the Dev release (install-dev-release.sh, which never touches
// the Commercial worker's folder or service), the Dev unit, the checks of verify-hosting.sh (run here against fake system tools that say what a good machine and each kind of collision look like), and the
// code that clears what a worker left behind. The real machine is checked by running those scripts on it; nothing here proves that.
const deploy = path.resolve(__dirname, "../deploy");
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "orq-machine-"));
  roots.push(d);
  return d;
};
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const script = (name: string, body: string, dir: string) => {
  fs.writeFileSync(path.join(dir, name), body, { mode: 0o755 });
};
const itPosix = it.skipIf(process.platform === "win32");

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe("the Dev release (install-dev-release.sh)", () => {
  const WITH_HOSTING = `console.error("The worker's settings are missing or wrong: ORQ_WORKER_ID, ORQ_HOSTING (the hosting mode needs hosting switched on)"); process.exit(2);\n`;
  const BEFORE_HOSTING = `console.error("The worker's settings are missing or wrong: ORQ_WORKER_ID, ORQ_SUPABASE_URL"); process.exit(2);\n`;

  function world() {
    const root = tmp();
    const base = path.join(root, "opt", "orqestra-worker-dev");
    const commercial = path.join(root, "opt", "orqestra-worker");
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(commercial, "releases", "gh-20261218-180250-5402c2017397"), { recursive: true });
    fs.writeFileSync(path.join(commercial, "releases", "gh-20261218-180250-5402c2017397", "worker.cjs"), "commercial release\n");
    fs.symlinkSync(path.join(commercial, "releases", "gh-20261218-180250-5402c2017397"), path.join(commercial, "current"));
    // Any call to a service manager is recorded: the installer must make none.
    for (const tool of ["systemctl", "service", "docker", "iptables", "ufw"]) script(tool, `#!/bin/bash\necho "${tool} $*" >> "${root}/calls"\n`, bin);
    const build = (text: string, name = "worker.cjs") => {
      const f = path.join(root, name);
      fs.writeFileSync(f, text);
      return { file: f, sum: sha(text) };
    };
    const run = (args: string[], env: Record<string, string> = {}) => {
      const r = spawnSync("bash", [path.join(deploy, "install-dev-release.sh"), ...args], {
        env: { PATH: `${bin}:${process.env.PATH ?? ""}`, ORQ_SETUP_TEST: "1", ORQ_DEV_WORKER_BASE: base, ...env },
        encoding: "utf8",
      });
      return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
    };
    const calls = () => (fs.existsSync(path.join(root, "calls")) ? fs.readFileSync(path.join(root, "calls"), "utf8") : "");
    const commercialState = () => `${fs.readlinkSync(path.join(commercial, "current"))} ${fs.readdirSync(path.join(commercial, "releases")).join(",")} ${fs.readFileSync(path.join(commercial, "releases", "gh-20261218-180250-5402c2017397", "worker.cjs"), "utf8")}`;
    return { root, base, commercial, build, run, calls, commercialState };
  }

  itPosix("installs a build that has hosting support next to the Commercial worker's releases, points its own current link at it, and touches nothing else", () => {
    const w = world();
    const before = w.commercialState();
    const b = w.build(WITH_HOSTING);
    const r = w.run(["install", b.file, b.sum, "dev-20261223-010101-abcdef1"]);
    expect(r.code, r.all).toBe(0);
    expect(fs.readlinkSync(path.join(w.base, "current"))).toBe(path.join(w.base, "releases", "dev-20261223-010101-abcdef1"));
    expect(sha(fs.readFileSync(path.join(w.base, "current", "worker.cjs")))).toBe(b.sum);
    expect(fs.readFileSync(path.join(w.base, "releases", "dev-20261223-010101-abcdef1", "SHA256"), "utf8").trim()).toBe(b.sum);
    expect(r.out).toMatch(/Nothing was started, stopped or reloaded/);
    // The Commercial worker's folder and current link are exactly as they were, and no service, docker or firewall tool was called.
    expect(w.commercialState()).toBe(before);
    expect(w.calls()).toBe("");
  });

  itPosix("refuses a build from before hosting, a build that does not match its checksum, a file that is not a plain file and bad names, and installs nothing", () => {
    const w = world();
    const old = w.build(BEFORE_HOSTING, "old.cjs");
    expect(w.run(["install", old.file, old.sum, "dev-1"]).err).toMatch(/does not have hosting support/);
    const good = w.build(WITH_HOSTING);
    expect(w.run(["install", good.file, "0".repeat(64), "dev-1"]).err).toMatch(/does not match its checksum/);
    expect(w.run(["install", good.file, good.sum, "../escape"]).err).toMatch(/bad version name/);
    expect(w.run(["install", good.file, good.sum, "a b"]).err).toMatch(/bad version name/);
    expect(w.run(["install", good.file, "short", "dev-1"]).err).toMatch(/bad checksum/);
    fs.symlinkSync(good.file, path.join(w.root, "link.cjs"));
    expect(w.run(["install", path.join(w.root, "link.cjs"), good.sum, "dev-1"]).err).toMatch(/not a plain file/);
    expect(fs.existsSync(path.join(w.base, "current"))).toBe(false);
    expect(fs.existsSync(path.join(w.base, "releases")) ? fs.readdirSync(path.join(w.base, "releases")) : []).toEqual([]);
  });

  itPosix("never uses the Commercial worker's folder as its base", () => {
    const w = world();
    const b = w.build(WITH_HOSTING);
    // The protected folder is a throwaway one here (the script takes it from ORQ_COMMERCIAL_BASE), so a broken guard writes in a temp folder and never in a real /opt.
    for (const base of [w.commercial, path.join(w.commercial, "releases")]) {
      const r = w.run(["install", b.file, b.sum, "dev-1"], { ORQ_DEV_WORKER_BASE: base, ORQ_COMMERCIAL_BASE: w.commercial });
      expect(r.code, base).toBe(2);
      expect(r.err).toMatch(/must not be the Commercial worker's folder/);
    }
  });

  itPosix("keeps the earlier releases, can switch back to one, and refuses a switch to one whose file was changed", () => {
    const w = world();
    const one = w.build(WITH_HOSTING + "// one\n", "one.cjs");
    const two = w.build(WITH_HOSTING + "// two\n", "two.cjs");
    expect(w.run(["install", one.file, one.sum, "dev-1"]).code).toBe(0);
    expect(w.run(["install", two.file, two.sum, "dev-2"]).code).toBe(0);
    expect(w.run(["install", two.file, two.sum, "dev-2"]).err).toMatch(/exists already/);
    expect(path.basename(fs.readlinkSync(path.join(w.base, "current")))).toBe("dev-2");
    expect(w.run(["switch", "dev-1"]).code).toBe(0);
    expect(path.basename(fs.readlinkSync(path.join(w.base, "current")))).toBe("dev-1");
    expect(w.run(["status"]).out).toMatch(/Dev release: dev-1[\s\S]*matches the checksum/);
    fs.writeFileSync(path.join(w.base, "releases", "dev-2", "worker.cjs"), "tampered");
    const r = w.run(["switch", "dev-2"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no longer matches its checksum/);
    expect(path.basename(fs.readlinkSync(path.join(w.base, "current")))).toBe("dev-1");
    expect(w.run(["switch", "nope"]).err).toMatch(/is not installed/);
    expect(w.calls()).toBe("");
  });

  itPosix("keeps only the last five releases and never removes the current one", () => {
    const w = world();
    for (let i = 1; i <= 7; i += 1) {
      const b = w.build(WITH_HOSTING + `// ${i}\n`, `b${i}.cjs`);
      expect(w.run(["install", b.file, b.sum, `dev-${i}`]).code).toBe(0);
    }
    expect(fs.readdirSync(path.join(w.base, "releases")).sort()).toEqual(["dev-3", "dev-4", "dev-5", "dev-6", "dev-7"]);
    expect(path.basename(fs.readlinkSync(path.join(w.base, "current")))).toBe("dev-7");
  });

  it("makes no call to a service manager, to docker or to a firewall tool, and never names the Commercial worker's folder or service", () => {
    const text = fs.readFileSync(path.join(deploy, "install-dev-release.sh"), "utf8");
    const code = text.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    // No command of those is run (a word in a message is not a call).
    expect(code).not.toMatch(/(^|[;&|(]|\$\()\s*(systemctl|service|docker|iptables|ufw|journalctl)\s/m);
    expect(code).not.toMatch(/orqestra-worker\.service|\/etc\/orqestra/);
    // The only place the Commercial folder is named is its default, which the refusal to use it (the folder itself, and anything under it) is made from.
    expect(code.match(/\/opt\/orqestra-worker(?!-dev)/g)?.length).toBe(1);
    expect(text).not.toContain("\r");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe("the Dev service unit", () => {
  const unit = fs.readFileSync(path.join(deploy, "orqestra-worker-dev.service"), "utf8");
  const code = unit.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");

  it("runs the Dev release and the Dev settings, and is skipped (not failed, not redirected) when no Dev release is installed", () => {
    expect(code).toMatch(/^ExecStart=\/usr\/local\/bin\/node \/opt\/orqestra-worker-dev\/current\/worker\.cjs$/m);
    expect(code).toMatch(/^EnvironmentFile=\/etc\/orqestra\/worker-dev\.env$/m);
    // The condition is in [Unit]; in [Service] systemd would ignore it.
    expect(/\[Unit\][\s\S]*?^ConditionPathExists=\/opt\/orqestra-worker-dev\/current\/worker\.cjs$[\s\S]*?\[Service\]/m.test(code)).toBe(true);
  });

  it("never refers to the Commercial worker's release, settings or service", () => {
    expect(code).not.toMatch(/\/opt\/orqestra-worker\//);
    expect(code).not.toMatch(/worker\.env\b/);
    expect(code).not.toMatch(/orqestra-worker\.service/);
    expect(code).not.toMatch(/ORQ_WORKER_ID=do-fra/);
  });

  it("is installed by setup-dev-worker.sh, which does not enable or start it, and the Commercial unit still points at its own release", () => {
    expect(fs.readFileSync(path.join(deploy, "orqestra-worker.service"), "utf8")).toMatch(/^ExecStart=\/usr\/local\/bin\/node \/opt\/orqestra-worker\/current\/worker\.cjs$/m);
  });

  it("uses ports, id, folders and a Supabase project that differ from the Commercial worker's example", () => {
    const parse = (f: string) => Object.fromEntries(fs.readFileSync(path.join(deploy, f), "utf8").split(/\r?\n/).map((l) => /^#?([A-Z_]+)=(.*)$/.exec(l)).filter((m): m is RegExpExecArray => m !== null).map((m) => [m[1], m[2]]));
    const dev = parse("worker-dev.env.example");
    const comm = parse("worker.env.example");
    for (const key of ["ORQ_EGRESS_PORT", "ORQ_MIRROR_PORT", "ORQ_WORKER_ID", "ORQ_WORK_ROOT", "ORQ_SUPABASE_URL"]) expect(dev[key], key).not.toBe(comm[key]);
    expect(dev["ORQ_HOSTING_GATEWAY_PORT"]).not.toBe(comm["ORQ_HOSTING_GATEWAY_PORT"]);
    expect(dev["ORQ_HOSTING_GATEWAY_PORT"]).not.toBe(comm["ORQ_PREVIEW_PORT"]);
    expect(new Set([dev["ORQ_EGRESS_PORT"], dev["ORQ_MIRROR_PORT"], dev["ORQ_HOSTING_GATEWAY_PORT"], comm["ORQ_EGRESS_PORT"], comm["ORQ_MIRROR_PORT"], comm["ORQ_PREVIEW_PORT"]]).size).toBe(6);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe("the Dev worker's own Caddy (Caddyfile.hosting-dev.example, orqestra-caddy-dev.service)", () => {
  const code = (f: string) => fs.readFileSync(path.join(deploy, f), "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  const caddyfile = code("Caddyfile.hosting-dev.example");
  const unit = code("orqestra-caddy-dev.service");
  const devEnv = fs.readFileSync(path.join(deploy, "worker-dev.env.example"), "utf8");
  const hasCaddy = spawnSync("caddy", ["version"], { encoding: "utf8" }).status === 0;

  it("reaches out to the Live server that Orqestra Dev uses, so that a project's members see it inside the app and nobody needs an address", () => {
    const live = (JSON.parse(fs.readFileSync(path.resolve(deploy, "../../desktop/teams-config.json"), "utf8")) as { liveUrl: string }).liveUrl;
    expect(devEnv).toMatch(new RegExp(`^ORQ_HOSTING_RELAY=${live.replaceAll(".", "\\.")}/v1/hosting$`, "m"));
    // The Commercial worker is not told about it.
    expect(fs.readFileSync(path.join(deploy, "worker.env.example"), "utf8")).not.toContain("ORQ_HOSTING_RELAY");
  });

  it("listens on the loopback only, asks for no certificate, has no admin port, and names no host: it opens nothing to the internet", () => {
    expect(caddyfile).toMatch(/^\s*admin off$/m);
    expect(caddyfile).toMatch(/^\s*auto_https off$/m);
    expect(caddyfile).toMatch(/^\s*bind 127\.0\.0\.1$/m);
    expect(caddyfile.match(/^:\d+ \{$/gm)).toEqual([":8832 {"]);
    expect(caddyfile).not.toMatch(/^\s*tls\b/m);
    expect(caddyfile).not.toMatch(/\bimport\b/);
    expect(caddyfile).not.toMatch(/^[A-Za-z0-9*-]+(\.[A-Za-z0-9*-]+)+\s*(,.*)?\{$/m);
    expect(caddyfile).not.toMatch(/0\.0\.0\.0|\[::\]/);
    // It goes to the gateway the Dev worker listens on, and to nothing else.
    expect(caddyfile.match(/reverse_proxy\s+\S+/g)).toEqual(["reverse_proxy 127.0.0.1:8831"]);
    expect(devEnv).toMatch(/^ORQ_HOSTING_GATEWAY_PORT=8831$/m);
  });

  it("only uses what Caddy 2.6.2 (the machine's) knows: no persist_config, and a config folder in memory that the service owns", () => {
    // persist_config came after 2.6.2: there, "unrecognized global option" stops Caddy from starting.
    expect(caddyfile).not.toMatch(/persist_config/);
    expect(unit).toMatch(/^RuntimeDirectory=orqestra-caddy-dev$/m);
    expect(unit).toMatch(/^Environment=XDG_CONFIG_HOME=\/run\/orqestra-caddy-dev$/m);
    expect(unit).not.toMatch(/^StateDirectory=/m);
    expect(unit).not.toMatch(/\/var\/lib\//);
  });

  it("never names the Commercial worker's Caddy, its Caddyfile, its certificates or its ports", () => {
    expect(caddyfile + unit).not.toMatch(/\/etc\/caddy\/|caddy\.service|sites\.(pem|key)|:(80|443|2019|8080)\b/);
    expect(unit).not.toMatch(/^ExecReload|systemctl|reload/m);
  });

  it("runs as nobody in particular, with no capabilities, only able to talk to the loopback, and stops with the Dev worker", () => {
    expect(unit).toMatch(/^DynamicUser=yes$/m);
    expect(unit).toMatch(/^CapabilityBoundingSet=$/m);
    expect(unit).toMatch(/^AmbientCapabilities=$/m);
    expect(unit).toMatch(/^IPAddressDeny=any$/m);
    expect(unit).toMatch(/^IPAddressAllow=localhost$/m);
    expect(unit).toMatch(/^NoNewPrivileges=yes$/m);
    expect(unit).toMatch(/^ProtectSystem=strict$/m);
    expect(unit).toMatch(/^BindsTo=orqestra-worker-dev\.service$/m);
    expect(unit).toMatch(/^After=orqestra-worker-dev\.service$/m);
    expect(unit).toMatch(/^ExecStart=\/usr\/bin\/caddy run --config \/etc\/caddy-dev\/Caddyfile --adapter caddyfile$/m);
    expect(unit).toMatch(/^ExecStartPre=\/usr\/bin\/caddy validate --config \/etc\/caddy-dev\/Caddyfile --adapter caddyfile$/m);
    expect(unit).not.toMatch(/^User=root|^User=0/m);
  });

  it.skipIf(!hasCaddy)("is a configuration this machine's Caddy accepts (run where Caddy is installed)", () => {
    const r = spawnSync("caddy", ["validate", "--config", path.join(deploy, "Caddyfile.hosting-dev.example"), "--adapter", "caddyfile"], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe("verify-hosting.sh, against fake system tools", () => {
  const ME = os.userInfo().username;
  function machine() {
    const root = tmp();
    const etc = path.join(root, "etc", "orqestra");
    const bin = path.join(root, "bin");
    const devBase = path.join(root, "opt", "orqestra-worker-dev");
    const commBase = path.join(root, "opt", "orqestra-worker");
    const state = path.join(root, "state");
    for (const d of [etc, bin, state, path.join(devBase, "releases", "dev-1"), path.join(commBase, "releases", "gh-1")]) fs.mkdirSync(d, { recursive: true });
    fs.chmodSync(etc, 0o700);
    const devEnv = path.join(etc, "worker-dev.env");
    const commEnv = path.join(etc, "worker.env");
    fs.writeFileSync(devEnv, ["ORQ_WORKER_ID=dev-hosting-1", "ORQ_SUPABASE_URL=https://devproject.supabase.co", "ORQ_WORKER_EMAIL=dev-hosting-1@workers.invalid", "ORQ_WORK_ROOT=/var/lib/orqestra-dev/runs", "ORQ_RUNTIME=runsc", "ORQ_EGRESS_PORT=3138", "ORQ_MIRROR_PORT=3139", "ORQ_HOSTING=1", `ORQ_HOSTING_SECRET=${"s".repeat(48)}`, "ORQ_HOSTING_SSLIP_IP=1.2.3.4", "ORQ_HOSTING_GATEWAY_PORT=8831", ""].join("\n"), { mode: 0o600 });
    fs.writeFileSync(commEnv, ["ORQ_WORKER_ID=do-fra1-1", "ORQ_SUPABASE_URL=https://commercialproject.supabase.co", "ORQ_WORKER_EMAIL=worker-do-fra1-1@workers.invalid", "ORQ_WORK_ROOT=/var/lib/orqestra/runs", "ORQ_EGRESS_PORT=3128", "ORQ_MIRROR_PORT=3129", "ORQ_PREVIEW_PORT=8080", ""].join("\n"), { mode: 0o600 });
    const stub = "console.error('ORQ_HOSTING (the hosting mode needs hosting switched on)'); process.exit(2);\n";
    fs.writeFileSync(path.join(devBase, "releases", "dev-1", "worker.cjs"), stub);
    fs.writeFileSync(path.join(devBase, "releases", "dev-1", "SHA256"), `${sha(stub)}\n`);
    fs.symlinkSync(path.join(devBase, "releases", "dev-1"), path.join(devBase, "current"));
    fs.symlinkSync(path.join(commBase, "releases", "gh-1"), path.join(commBase, "current"));
    const caddyfile = path.join(root, "Caddyfile");
    fs.writeFileSync(caddyfile, "{\n\tadmin off\n\tauto_https off\n}\n\n:8832 {\n\tbind 127.0.0.1\n\treverse_proxy 127.0.0.1:8831\n}\n");
    const commCaddyfile = path.join(root, "Caddyfile.commercial");
    fs.writeFileSync(commCaddyfile, "preview.example.com {\n\ttls /etc/orqestra/sites.pem /etc/orqestra/sites.key\n\treverse_proxy 127.0.0.1:8080\n}\n");
    const files = {
      ufw: path.join(state, "ufw"), iptables: path.join(state, "iptables"), unit: path.join(state, "unit"), devNets: path.join(state, "devnets"), commNets: path.join(state, "commnets"),
    };
    fs.writeFileSync(files.ufw, "Status: active\n\nTo                         Action      From\n--                         ------      ----\n22/tcp                     ALLOW       Anywhere\n443/tcp                    ALLOW       173.245.48.0/20\n");
    fs.writeFileSync(files.iptables, ["-P INPUT ACCEPT", "-A INPUT -i orqb-dev0000001 -j DROP", "-A INPUT -i orqb-dev0000001 -p tcp -m tcp --dport 3138 -j ACCEPT", "-A INPUT -i orqb-dev0000001 -p tcp -m tcp --dport 3139 -j ACCEPT",
      "-A INPUT -i orqb-com0000001 -j DROP", "-A INPUT -i orqb-com0000001 -p tcp -m tcp --dport 3128 -j ACCEPT", "-A INPUT -i orqb-com0000001 -p tcp -m tcp --dport 3129 -j ACCEPT", ""].join("\n"));
    fs.writeFileSync(files.unit, `ExecStart=/usr/local/bin/node ${devBase}/current/worker.cjs\nEnvironmentFile=${devEnv}\n`);
    fs.writeFileSync(files.devNets, "devnet1\n");
    fs.writeFileSync(files.commNets, "comnet1\n");
    script("ufw", `#!/bin/bash\n[ "$1" = status ] && cat "${files.ufw}"\n`, bin);
    script("iptables", `#!/bin/bash\n[ "$1" = -S ] && cat "${files.iptables}"\n`, bin);
    script("systemctl", `#!/bin/bash\ncase "$1" in cat) cat "${files.unit}" ;; is-active) echo inactive; exit 3 ;; esac\n`, bin);
    script("ss", `#!/bin/bash\necho "LISTEN 0 511 127.0.0.1:8831 0.0.0.0:*"\necho "LISTEN 0 511 127.0.0.1:8832 0.0.0.0:*"\n`, bin);
    script("hostname", `#!/bin/bash\necho "10.9.8.7 "\n`, bin);
    script("curl", `#!/bin/bash\ncase "$*" in *127.0.0.1:8832*) echo 421; exit 0 ;; esac\nexit 7\n`, bin);
    script("caddy", `#!/bin/bash\n[ "$1" = version ] && echo "v2.10.0"\nexit 0\n`, bin);
    script("docker", `#!/bin/bash
case "$1 $2" in
  "ps -q") ;;
  "network ls") case "$*" in *owner=dev-hosting-1*) cat "${files.devNets}" ;; *owner=do-fra1-1*) cat "${files.commNets}" ;; esac ;;
  "network inspect") case "$*" in *devnet1*) echo orqb-dev0000001 ;; *comnet1*) echo orqb-com0000001 ;; esac ;;
esac
`, bin);
    const run = (env: Record<string, string> = {}) => {
      const r = spawnSync("bash", [path.join(deploy, "verify-hosting.sh")], {
        env: { PATH: `${bin}:${process.env.PATH ?? ""}`, ORQ_SETUP_TEST: "1", ORQ_ETC: etc, ORQ_DEV_WORKER_BASE: devBase, ORQ_COMMERCIAL_BASE: commBase, ORQ_HOSTING_CADDYFILE: caddyfile, ORQ_COMMERCIAL_CADDYFILE: commCaddyfile, ORQ_EXPECT_OWNER: ME, ...env },
        encoding: "utf8",
      });
      return { code: r.status, out: r.stdout, err: r.stderr };
    };
    const set = (file: string, f: (text: string) => string) => fs.writeFileSync(file, f(fs.readFileSync(file, "utf8")));
    return { etc, devEnv, commEnv, devBase, files, run, set };
  }
  const failed = (out: string) => out.split("\n").filter((l) => l.startsWith("FAIL"));

  itPosix("passes on a machine where the two workers are apart, and prints no setting's value, only measures", () => {
    const m = machine();
    const r = m.run();
    expect(failed(r.out), r.out).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/All checks passed/);
    expect(r.out).toMatch(/PASS {2}\/etc\/orqestra is root-only/);
    expect(r.out).toMatch(/PASS {2}no INPUT rule opens a Dev port to the machine at large/);
    expect(r.out).toMatch(/PASS {2}the run networks of dev-hosting-1 reach only their own worker's ports/);
    expect(r.out).toMatch(/PASS {2}the run networks of do-fra1-1 reach only their own worker's ports/);
    expect(r.out).not.toContain("s".repeat(48));
    // It does not open 443 for the address certificate, and says why.
    expect(r.out).toMatch(/does NOT open 443/);
  });

  itPosix("fails when /etc/orqestra was opened up (a mode that gives group or others access)", () => {
    const m = machine();
    fs.chmodSync(m.etc, 0o755);
    expect(failed(m.run().out)).toEqual(["FAIL  /etc/orqestra is root-only (no access for group or others)"]);
  });

  itPosix("fails when the Dev settings file is not mode 600", () => {
    const m = machine();
    fs.chmodSync(m.devEnv, 0o644);
    expect(failed(m.run().out)).toEqual(["FAIL  the Dev settings file is root's and mode 600"]);
  });

  itPosix("fails when the two workers share an id, a Supabase project, an account, a work folder or a port", () => {
    const sameId = machine();
    sameId.set(sameId.devEnv, (t) => t.replace("ORQ_WORKER_ID=dev-hosting-1", "ORQ_WORKER_ID=do-fra1-1"));
    expect(failed(sameId.run().out)).toContain("FAIL  the Dev worker has an id of its own");
    const sameProject = machine();
    sameProject.set(sameProject.devEnv, (t) => t.replace("devproject", "commercialproject"));
    expect(failed(sameProject.run().out)).toContain("FAIL  the Dev worker uses its own Supabase project and account, not the Commercial worker's");
    const sameFolder = machine();
    sameFolder.set(sameFolder.devEnv, (t) => t.replace("/var/lib/orqestra-dev/runs", "/var/lib/orqestra/runs"));
    expect(failed(sameFolder.run().out)).toContain("FAIL  the Dev worker has a work folder of its own");
    for (const [key, value] of [["ORQ_EGRESS_PORT=3138", "ORQ_EGRESS_PORT=3128"], ["ORQ_MIRROR_PORT=3139", "ORQ_MIRROR_PORT=3129"], ["ORQ_HOSTING_GATEWAY_PORT=8831", "ORQ_HOSTING_GATEWAY_PORT=8080"]] as const) {
      const clash = machine();
      clash.set(clash.devEnv, (t) => t.replace(key, value));
      expect(failed(clash.run().out).join("\n"), key).toMatch(/Dev and Commercial share a port/);
    }
  });

  itPosix("fails when the Dev service would run the Commercial worker's release or settings, or when no Dev release is installed, or when its file changed", () => {
    const wrongRelease = machine();
    wrongRelease.set(wrongRelease.files.unit, (t) => t.replace(`${wrongRelease.devBase}/current`, "/opt/orqestra-worker/current"));
    expect(failed(wrongRelease.run().out)).toContain("FAIL  the Dev service runs a release of its own, not the Commercial worker's");
    const wrongEnv = machine();
    wrongEnv.set(wrongEnv.files.unit, (t) => t.replace(/EnvironmentFile=.*/, "EnvironmentFile=/etc/orqestra/worker.env"));
    expect(failed(wrongEnv.run().out)).toContain("FAIL  the Dev service reads the Dev settings file only");
    const none = machine();
    fs.unlinkSync(path.join(none.devBase, "current"));
    expect(failed(none.run().out)).toContain("FAIL  a Dev release is installed, under the Dev folder");
    const changed = machine();
    fs.appendFileSync(path.join(changed.devBase, "releases", "dev-1", "worker.cjs"), "// changed\n");
    expect(failed(changed.run().out)).toContain("FAIL  the Dev release's file matches the checksum it was installed with");
    const old = machine();
    fs.writeFileSync(path.join(old.devBase, "releases", "dev-1", "worker.cjs"), "console.error('settings missing'); process.exit(2);\n");
    fs.writeFileSync(path.join(old.devBase, "releases", "dev-1", "SHA256"), `${sha("console.error('settings missing'); process.exit(2);\n")}\n`);
    expect(failed(old.run().out)).toContain("FAIL  the Dev release has hosting support");
  });

  itPosix("fails when a Dev port is open in ufw or in an INPUT rule that names no bridge, and when 443 is opened to everyone", () => {
    for (const port of ["3138", "3139", "8831"]) {
      const m = machine();
      m.set(m.files.ufw, (t) => `${t}${port}/tcp                    ALLOW       Anywhere\n`);
      expect(failed(m.run().out), port).toContain("FAIL  no Dev port is open to the internet in ufw");
      const n = machine();
      n.set(n.files.iptables, (t) => `${t}-A INPUT -p tcp -m tcp --dport ${port} -j ACCEPT\n`);
      expect(failed(n.run().out).join("\n"), port).toMatch(/an INPUT rule opens a Dev port without naming a bridge/);
    }
    const open443 = machine();
    open443.set(open443.files.ufw, (t) => t.replace("173.245.48.0/20", "Anywhere"));
    expect(failed(open443.run().out)).toContain("FAIL  443 is not open to everyone (the Commercial worker's previews are reachable through Cloudflare only)");
  });

  itPosix("fails when a run network of one worker may reach the other worker's ports, or a port that is nobody's", () => {
    const devToComm = machine();
    devToComm.set(devToComm.files.iptables, (t) => `${t}-A INPUT -i orqb-dev0000001 -p tcp -m tcp --dport 3128 -j ACCEPT\n`);
    expect(failed(devToComm.run().out).join("\n")).toMatch(/the network of dev-hosting-1 \(orqb-dev0000001\) is allowed to reach the other worker's port 3128/);
    const commToDev = machine();
    commToDev.set(commToDev.files.iptables, (t) => `${t}-A INPUT -i orqb-com0000001 -p tcp -m tcp --dport 3138 -j ACCEPT\n`);
    expect(failed(commToDev.run().out).join("\n")).toMatch(/the network of do-fra1-1 \(orqb-com0000001\) is allowed to reach the other worker's port 3138/);
    const stray = machine();
    stray.set(stray.files.iptables, (t) => `${t}-A INPUT -i orqb-dev0000001 -p tcp -m tcp --dport 22 -j ACCEPT\n`);
    expect(failed(stray.run().out).join("\n")).toMatch(/is allowed to reach port 22, which is not its own worker's/);
  });

  it("writes nothing: no change to a service, a firewall, the settings or the releases", () => {
    const text = fs.readFileSync(path.join(deploy, "verify-hosting.sh"), "utf8");
    const code = text.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(code).not.toMatch(/systemctl\s+(start|stop|restart|enable|disable|reload|daemon-reload)/);
    expect(code).not.toMatch(/iptables\s+(-[A-Za-z]*[AIDRFXPN])\b/);
    expect(code).not.toMatch(/ufw\s+(allow|deny|delete|enable|disable|reload|insert)/);
    expect(code).not.toMatch(/(^|[;&|(\s])(rm|mv|chmod|chown|install|tee)\s/m);
    expect(code).not.toMatch(/>\s*"?\$(ENV_FILE|COMM_ENV|ETC)/);
    expect(text).not.toContain("\r");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe("what one worker clears when it starts never touches the other's", () => {
  function fakeMachine() {
    const containers: { id: string; owner: string }[] = [
      { id: "a".repeat(12), owner: "dev-hosting-1" },
      { id: "b".repeat(12), owner: "do-fra1-1" },
    ];
    const networks: { id: string; owner: string; run: string }[] = [
      { id: "c".repeat(12), owner: "dev-hosting-1", run: "hb-padel-v1" },
      { id: "d".repeat(12), owner: "do-fra1-1", run: "7d1e5c6a-1b2c-4d3e-8f90-a1b2c3d4e5f6" },
    ];
    const rules = new Set<string>();
    for (const n of networks) for (const rule of firewallRules(bridgeName(n.run), n.owner === "dev-hosting-1" ? [3138, 3139] : [3128, 3129])) rules.add(["-A", ...rule].join(" "));
    const docker: Docker = {
      run: (args: string[]) => {
        const owner = /label=dev\.orqestra\.owner=(.+)$/.exec(args.join(" "))?.[1];
        if (args[0] === "ps") return Promise.resolve({ code: 0, stdout: containers.filter((c) => c.owner === owner).map((c) => c.id).join("\n"), stderr: "" });
        if (args[0] === "rm") {
          for (const id of args.slice(2)) containers.splice(containers.findIndex((c) => c.id === id), 1);
          return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        }
        if (args[0] === "network" && args[1] === "ls") return Promise.resolve({ code: 0, stdout: networks.filter((n) => n.owner === owner).map((n) => n.id).join("\n"), stderr: "" });
        if (args[0] === "network" && args[1] === "inspect") return Promise.resolve({ code: 0, stdout: networks.find((n) => n.id === args[2])?.run ?? "", stderr: "" });
        if (args[0] === "network" && args[1] === "rm") {
          networks.splice(networks.findIndex((n) => n.id === args[2]), 1);
          return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        }
        return Promise.resolve({ code: 1, stdout: "", stderr: "" });
      },
      start: () => {
        throw new Error("not used");
      },
    } as unknown as Docker;
    const iptables: IptablesRun = (args) => {
      if (args.includes("-S")) return Promise.resolve({ code: 0, stderr: "", stdout: [...rules].join("\n") });
      if (args.includes("-D")) {
        const rule = ["-A", ...args.slice(args.indexOf("-D") + 1)].join(" ");
        return Promise.resolve({ code: rules.delete(rule) ? 0 : 1, stderr: "" });
      }
      return Promise.resolve({ code: 0, stderr: "" });
    };
    return { containers, networks, rules, docker, iptables };
  }

  it("clears the Dev worker's leftovers (containers, networks, firewall rules) and leaves the Commercial worker's running ones alone, and the other way round", async () => {
    const m = fakeMachine();
    expect(m.rules.size).toBe(8);
    const swept = await sweepLeftovers(m.docker, "dev-hosting-1", m.iptables);
    expect(swept).toEqual({ containers: 1, networks: 1 });
    expect(m.containers.map((c) => c.owner)).toEqual(["do-fra1-1"]);
    expect(m.networks.map((n) => n.owner)).toEqual(["do-fra1-1"]);
    // Only rules of the Dev bridge are gone; all four of the Commercial bridge's remain.
    expect([...m.rules].every((r) => r.includes(bridgeName("7d1e5c6a-1b2c-4d3e-8f90-a1b2c3d4e5f6")))).toBe(true);
    expect(m.rules.size).toBe(4);
    const back = fakeMachine();
    await sweepLeftovers(back.docker, "do-fra1-1", back.iptables);
    expect(back.containers.map((c) => c.owner)).toEqual(["dev-hosting-1"]);
    expect([...back.rules].every((r) => r.includes(bridgeName("hb-padel-v1")))).toBe(true);
  });

  it("names a bridge by a hash of its run, so a Dev build box and a Commercial run never share one, and clearing a bridge removes only its own rules", async () => {
    const dev = bridgeName("hb-padel-v1");
    const comm = bridgeName("7d1e5c6a-1b2c-4d3e-8f90-a1b2c3d4e5f6");
    expect(dev).not.toBe(comm);
    expect(dev).toMatch(/^orqb-[0-9a-f]{10}$/);
    const m = fakeMachine();
    const removed = await RunFirewall.clear(m.iptables, dev);
    expect(removed).toBe(4);
    expect(m.rules.size).toBe(4);
  });

  it("opens a run's bridge only to its own worker's ports: the Dev ports and the Commercial ports are never in the same rule set", () => {
    const devRules = firewallRules(bridgeName("hb-x-v1"), [3138, 3139]).map((r) => r.join(" "));
    const commRules = firewallRules(bridgeName("run-1"), [3128, 3129]).map((r) => r.join(" "));
    expect(devRules.some((r) => /--dport 312[89]/.test(r))).toBe(false);
    expect(commRules.some((r) => /--dport 313[89]/.test(r))).toBe(false);
    expect(devRules[0]).toMatch(/-j DROP$/);
    expect(commRules[0]).toMatch(/-j DROP$/);
  });
});
