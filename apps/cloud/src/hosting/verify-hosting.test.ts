import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// apps/cloud/deploy/verify-hosting.sh, with the machine's commands replaced by stand-ins: every check must pass for a machine that is as
// designed, and each one must fail, alone, for a machine that is not. Only meant for a Unix shell (the script runs on the worker).
const SCRIPT = path.resolve(__dirname, "../../deploy/verify-hosting.sh");
const SECRET = "supersecretvalue-supersecretvalue-0123456789";

const STUBS: Record<string, string> = {
  id: 'echo 0',
  hostname: 'echo 161.35.194.152',
  ss: 'echo "${STUB_SS-LISTEN 0 511 127.0.0.1:8831 0.0.0.0:*}"',
  curl: 'exit "${STUB_CURL:-7}"',
  caddy: 'exit "${STUB_CADDY:-0}"',
  ufw: 'echo "${STUB_UFW-443/tcp ALLOW 173.245.48.0/20}"',
  systemctl: 'case "$1" in cat) echo "ExecStart=/usr/local/bin/node $STUB_DEVBASE/current/worker.cjs"; echo "EnvironmentFile=$STUB_ENV" ;; is-active) echo inactive; exit 3 ;; esac',
  iptables: 'exit 0',
  docker: `
case "$1" in
  ps) echo "\${STUB_PS-abc123}" ;;
  run) exit "\${STUB_PROBE:-0}" ;;
  network) echo "\${STUB_INTERNAL:-true}" ;;
  inspect)
    fmt="$3"
    case "$fmt" in
      "{{.Name}}") echo "/orq-host-padel-v1" ;;
      *Privileged*) echo "\${STUB_PRIV:-false}" ;;
      *ReadonlyRootfs*) echo "\${STUB_RO:-true}" ;;
      *CapDrop*) echo "\${STUB_CAPDROP-[ALL]}" ;;
      *SecurityOpt*) echo "\${STUB_SECOPT-[no-new-privileges]}" ;;
      *Memory*) echo "\${STUB_MEM:-536870912}" ;;
      *PidsLimit*) echo "\${STUB_PIDS:-128}" ;;
      *NanoCpus*) echo "\${STUB_CPU:-500000000}" ;;
      *PortBindings*) p="\${STUB_PORTS:-}"; [ -n "$p" ] || p='{}'; echo "$p" ;;
      *Config.User*) echo "\${STUB_USER-1000:1000}" ;;
      *Destination*) echo "\${STUB_RW:-false}" ;;
      *Mounts*) echo "\${STUB_MOUNTS-/srv/hosting/padel/v1 }" ;;
      *Runtime*) echo "\${STUB_RUNTIME:-runsc}" ;;
      *NetworkMode*) echo "\${STUB_NETMODE:-orq-hnet-padel}" ;;
    esac ;;
esac`,
};

describe.skipIf(process.platform === "win32")("the hosting check for a worker machine", () => {
  let dir = "";
  const files = { env: "", caddy: "", bin: "" };
  const GOOD_ENV = `ORQ_HOSTING=1\nORQ_HOSTING_SECRET=${SECRET}\nORQ_HOSTING_DOMAIN=orqestra-sites.se\nORQ_RUNTIME=runsc\nORQ_HOSTING_GATEWAY_PORT=8831\nORQ_WORKER_ID=dev-hosting-1\nORQ_SUPABASE_URL=https://dev.supabase.co\nORQ_WORKER_EMAIL=dev@workers.invalid\nORQ_WORK_ROOT=/var/lib/orqestra-dev/runs\nORQ_EGRESS_PORT=3138\nORQ_MIRROR_PORT=3139\n`;
  const COMMERCIAL_ENV = "ORQ_WORKER_ID=do-fra1-1\nORQ_SUPABASE_URL=https://commercial.supabase.co\nORQ_WORKER_EMAIL=c@workers.invalid\nORQ_WORK_ROOT=/var/lib/orqestra/runs\nORQ_EGRESS_PORT=3128\nORQ_MIRROR_PORT=3129\n";
  const ME = os.userInfo().username;
  const GOOD_CADDY = "*.orqestra-sites.se {\n\ttls /etc/orqestra/sites.pem /etc/orqestra/sites.key\n\treverse_proxy 127.0.0.1:8831\n}\n\npreview.example.com {\n\treverse_proxy 127.0.0.1:8080\n}\n";

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-verify-hosting-"));
    files.bin = path.join(dir, "bin");
    fs.mkdirSync(files.bin);
    for (const [name, body] of Object.entries(STUBS)) fs.writeFileSync(path.join(files.bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    // The machine's folders: /etc/orqestra (root-only), the Dev release, and the Commercial worker's own.
    fs.mkdirSync(path.join(dir, "etc"), { mode: 0o700 });
    fs.chmodSync(path.join(dir, "etc"), 0o700);
    fs.writeFileSync(path.join(dir, "etc", "worker.env"), COMMERCIAL_ENV, { mode: 0o600 });
    const release = path.join(dir, "opt-dev", "releases", "dev-1");
    fs.mkdirSync(release, { recursive: true });
    const stub = "console.error('ORQ_HOSTING (the hosting mode needs hosting switched on)'); process.exit(2);\n";
    fs.writeFileSync(path.join(release, "worker.cjs"), stub);
    fs.writeFileSync(path.join(release, "SHA256"), `${createHash("sha256").update(stub).digest("hex")}\n`);
    fs.symlinkSync(release, path.join(dir, "opt-dev", "current"));
    fs.mkdirSync(path.join(dir, "opt", "releases", "gh-1"), { recursive: true });
    fs.symlinkSync(path.join(dir, "opt", "releases", "gh-1"), path.join(dir, "opt", "current"));
    files.env = path.join(dir, "etc", "worker-dev.env");
    files.caddy = path.join(dir, "Caddyfile");
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const run = (stub: Record<string, string> = {}, env = GOOD_ENV, caddy = GOOD_CADDY) => {
    fs.writeFileSync(files.env, env, { mode: 0o600 });
    fs.chmodSync(files.env, 0o600);
    fs.writeFileSync(files.caddy, caddy);
    const r = spawnSync("bash", [SCRIPT], { encoding: "utf8", env: { ...process.env, ...stub, PATH: `${files.bin}${path.delimiter}${process.env.PATH}`, ORQ_WORKER_ENV: files.env, ORQ_HOSTING_CADDYFILE: files.caddy, ORQ_ETC: path.join(dir, "etc"), ORQ_DEV_WORKER_BASE: path.join(dir, "opt-dev"), ORQ_COMMERCIAL_BASE: path.join(dir, "opt"), ORQ_EXPECT_OWNER: ME, STUB_DEVBASE: path.join(dir, "opt-dev"), STUB_ENV: files.env }, timeout: 30_000 });
    const lines = r.stdout.split("\n");
    return { code: r.status, out: r.stdout, fails: lines.filter((l) => l.startsWith("FAIL")).map((l) => l.slice(6)), passes: lines.filter((l) => l.startsWith("PASS")).length };
  };

  it("passes for a machine that is as designed, and prints no secret", () => {
    const r = run();
    expect(r.fails).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("All checks passed.");
    expect(r.passes).toBeGreaterThanOrEqual(25);
    expect(r.out).not.toContain(SECRET);
  });

  const cases: [string, Record<string, string>, string, string?, string?][] = [
    ["the gateway is open to every address", { STUB_SS: "LISTEN 0 511 0.0.0.0:8831 0.0.0.0:*" }, "the gateway listens on 127.0.0.1 only"],
    ["the gateway is not running", { STUB_SS: "" }, "the gateway listens on port 8831"],
    ["the gateway answers on the machine's own address", { STUB_CURL: "0" }, "the gateway is not reachable on the machine's own address"],
    ["Caddy does not accept its file", { STUB_CADDY: "1" }, "Caddy accepts its configuration"],
    ["a name goes straight to a project", {}, "no name goes straight to a project or to a private address", GOOD_ENV, `${GOOD_CADDY}\nx.test {\n\treverse_proxy 172.30.0.2:3000\n}\n`],
    ["no name goes to the gateway", {}, "hosted names go to the gateway on 127.0.0.1:8831", GOOD_ENV, "x.test {\n\treverse_proxy 127.0.0.1:8080\n}\n"],
    ["a project is privileged", { STUB_PRIV: "true" }, "orq-host-padel-v1: not privileged"],
    ["a project can write its own system", { STUB_RO: "false" }, "orq-host-padel-v1: read-only system"],
    ["a project keeps its capabilities", { STUB_CAPDROP: "[]" }, "orq-host-padel-v1: every Linux capability dropped"],
    ["a project may gain privileges", { STUB_SECOPT: "[]" }, "orq-host-padel-v1: no new privileges"],
    ["a project has no memory limit", { STUB_MEM: "0" }, "orq-host-padel-v1: a memory limit"],
    ["a project has no process limit", { STUB_PIDS: "-1" }, "orq-host-padel-v1: a limit on processes"],
    ["a project has no CPU limit", { STUB_CPU: "0" }, "orq-host-padel-v1: a limit on CPU"],
    ["a project publishes a port", { STUB_PORTS: '{"3000/tcp":[{"HostPort":"3000"}]}' }, "orq-host-padel-v1: no published port"],
    ["a project runs as root", { STUB_USER: "root" }, "orq-host-padel-v1: not run as root"],
    ["a project runs as uid 0", { STUB_USER: "0:0" }, "orq-host-padel-v1: not run as root"],
    ["a project has no user at all", { STUB_USER: "" }, "orq-host-padel-v1: not run as root"],
    ["a project has the docker socket", { STUB_MOUNTS: "/var/run/docker.sock /srv/x " }, "orq-host-padel-v1: the docker socket is not mounted"],
    ["a project may change its own files", { STUB_RW: "true" }, "orq-host-padel-v1: the project folder is read-only"],
    ["a project is not on gVisor", { STUB_RUNTIME: "runc" }, "orq-host-padel-v1: runs on gVisor"],
    ["a project is on the default network", { STUB_NETMODE: "bridge" }, "orq-host-padel-v1: on a network of its own"],
    ["a project's network has a way out", { STUB_INTERNAL: "false" }, "orq-host-padel-v1: that network has no way out"],
    ["the metadata address answers", { STUB_PROBE: "1" }, "the provider's metadata address cannot be reached from a project's network"],
    ["the gateway's port is open in the firewall", { STUB_UFW: "443/tcp ALLOW 173.245.48.0/20\n8831/tcp ALLOW Anywhere" }, "no Dev port is open to the internet in ufw"],
    ["port 443 is opened to everyone", { STUB_UFW: "443/tcp ALLOW Anywhere" }, "443 is not open to everyone (the Commercial worker's previews are reachable through Cloudflare only)"],
    ["hosting is switched off", {}, "hosting is switched on (ORQ_HOSTING=1)", GOOD_ENV.replace("ORQ_HOSTING=1", "ORQ_HOSTING=0")],
    ["the secret is short", {}, "the hosting secret is at least 32 characters", GOOD_ENV.replace(SECRET, "short")],
    ["a project is on the app's own domain", {}, "hosted projects are never on the app's own domain", GOOD_ENV.replace("orqestra-sites.se", "x.orqestra.se")],
    ["no domain is set", {}, "a domain or an address is set", GOOD_ENV.replace("ORQ_HOSTING_DOMAIN=orqestra-sites.se\n", "")],
  ];
  for (const [what, stub, failing, env, caddy] of cases) {
    it(`fails, and only for that, when ${what}`, () => {
      const r = run(stub, env ?? GOOD_ENV, caddy ?? GOOD_CADDY);
      expect(r.fails).toContain(failing);
      // A single fault is reported once, so one wrong thing is not mistaken for many (the runtime and the metadata probe depend on others).
      expect(r.code).toBe(1);
      expect(r.fails.length).toBeLessThanOrEqual(2);
      expect(r.out).not.toContain(SECRET);
    });
  }

  it("says plainly when no project is running, and when the probe cannot run, instead of failing", () => {
    const none = run({ STUB_PS: "" });
    expect(none.fails).toEqual([]);
    expect(none.out).toMatch(/NOTE {2}no hosted project is running/);
    const noProbe = run({ STUB_PROBE: "125" });
    expect(noProbe.fails).toEqual([]);
    expect(noProbe.out).toMatch(/NOTE {2}the metadata probe could not run/);
  });

  it("refuses to run unless it is root", () => {
    const bin2 = path.join(dir, "bin2");
    fs.mkdirSync(bin2, { recursive: true });
    fs.writeFileSync(path.join(bin2, "id"), "#!/usr/bin/env bash\necho 1000\n", { mode: 0o755 });
    const r = spawnSync("bash", [SCRIPT], { encoding: "utf8", env: { ...process.env, PATH: `${bin2}${path.delimiter}${process.env.PATH}` } });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("Run as root.");
  });
});
