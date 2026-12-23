import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// apps/cloud/deploy/hosting-leftovers.sh: what is left of the Dev hosting worker's projects on the machine, read-only, run here against fake docker and iptables commands.
const script = path.resolve(__dirname, "../deploy/hosting-leftovers.sh");
// The script runs on the Linux machine, and the fake docker and iptables are bash scripts found through PATH: not on Windows.
const itPosix = it.skipIf(process.platform === "win32");
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

function machine(opts: { dev?: boolean } = { dev: true }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-leftovers-"));
  roots.push(root);
  const bin = path.join(root, "bin");
  const work = path.join(root, "work");
  const etc = path.join(root, "etc");
  for (const d of [bin, work, etc]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(etc, "worker-dev.env"), `ORQ_WORKER_ID=dev-hosting-1\nORQ_WORK_ROOT=${work}\n`);
  fs.writeFileSync(path.join(etc, "worker.env"), "ORQ_WORKER_ID=do-fra1-1\n");
  const calls = path.join(root, "calls");
  // What docker would say: the Dev worker's things when asked for its label, the Commercial worker's when asked for its own (the script must never ask).
  const dev = opts.dev === false ? "" : "orq-host-padel_aaaaaaaaaaaa-v1 Up 5 minutes\n";
  const bashDocker = `#!/bin/bash
echo "docker $*" >> "${calls}"
case "$*" in
  "ps -a --filter label=dev.orqestra.worker=dev-hosting-1 --format"*) printf '%s' "${dev}" ;;
  "ps -a --filter label=dev.orqestra.owner=dev-hosting-1 --format"*) [ -n "${dev}" ] && printf 'hb-padel_aaaaaaaaaaaa-v1-box Exited (0) 1 minute ago\\n' ;;
  "ps -a --filter label=dev.orqestra.worker=do-fra1-1"*) printf 'orq-host-commercial_bbbbbbbbbbbb-v7 Up 3 days\\n' ;;
  "network ls -q --filter label=dev.orqestra.worker=dev-hosting-1") [ -n "${dev}" ] && echo net1 ;;
  "network ls -q --filter label=dev.orqestra.owner=dev-hosting-1") ;;
  "network ls -q --filter label=dev.orqestra.worker=do-fra1-1") echo net9 ;;
  "network inspect --format {{.Name}} net1") echo orq-hnet-padel_aaaaaaaaaaaa ;;
  "network inspect --format {{index .Options \\"com.docker.network.bridge.name\\"}} net1") echo orqb-dev0000001 ;;
esac
`;
  fs.writeFileSync(path.join(bin, "docker"), bashDocker, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "iptables"), `#!/bin/bash\necho "iptables $*" >> "${calls}"\n[ "$1" = -w ] && shift\n[ "$1" = -S ] && { echo "-A INPUT -i orqb-dev0000001 -j DROP"; echo "-A INPUT -i orqb-com0000001 -j DROP"; }\nexit 0\n`, { mode: 0o755 });
  if (opts.dev !== false) {
    fs.mkdirSync(path.join(work, "hosting", "padel_aaaaaaaaaaaa", "v1"), { recursive: true });
    fs.writeFileSync(path.join(work, "hosting", "padel_aaaaaaaaaaaa", "v1", "server.js"), "x");
    fs.mkdirSync(path.join(work, "hosting", "other_cccccccccccc", "v1"), { recursive: true });
  }
  const run = (args: string[] = [], env: Record<string, string> = {}) => {
    const r = spawnSync("bash", [script, ...args], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, ORQ_WORKER_ENV: path.join(etc, "worker-dev.env"), ORQ_COMMERCIAL_ENV: path.join(etc, "worker.env"), ...env } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  return { root, work, run, calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8") : "") };
}

describe("what is left of the Dev hosting worker's projects", () => {
  itPosix("says nothing is left, and exits 0, when nothing of the Dev worker's remains", () => {
    const m = machine({ dev: false });
    const r = m.run();
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Nothing is left\./);
  });

  itPosix("lists the Dev worker's containers, build boxes, networks, firewall rules and project folders, exits 1, and prints the commands that would remove exactly those", () => {
    const m = machine();
    const r = m.run();
    expect(r.code).toBe(1);
    for (const line of ["orq-host-padel_aaaaaaaaaaaa-v1 Up 5 minutes", "hb-padel_aaaaaaaaaaaa-v1-box", "orq-hnet-padel_aaaaaaaaaaaa", "-A INPUT -i orqb-dev0000001 -j DROP", "padel_aaaaaaaaaaaa", "other_cccccccccccc"]) expect(r.out, line).toContain(line);
    expect(r.out).toContain("docker rm -f orq-host-padel_aaaaaaaaaaaa-v1");
    expect(r.out).toContain("docker network rm orq-hnet-padel_aaaaaaaaaaaa");
    expect(r.out).toContain("iptables -w -D INPUT -i orqb-dev0000001 -j DROP");
    expect(r.out).toContain(`rm -r -- '${m.work}/hosting/padel_aaaaaaaaaaaa'`);
  });

  itPosix("never lists or names anything of the Commercial worker's, and never asks for it", () => {
    const m = machine();
    const r = m.run();
    expect(r.out).not.toMatch(/commercial_|net9|orqb-com0000001|do-fra1-1/);
    expect(m.calls()).not.toMatch(/label=dev\.orqestra\.(worker|owner)=do-fra1-1/);
  });

  itPosix("changes nothing: it only asks docker and iptables to list, and runs none of the commands it prints", () => {
    const m = machine();
    m.run();
    const calls = m.calls();
    expect(calls).not.toMatch(/docker (rm|network rm|stop|kill|run|exec)/);
    expect(calls).not.toMatch(/iptables.* -(D|A|I|F|X|R)\b/);
    expect(fs.existsSync(path.join(m.work, "hosting", "padel_aaaaaaaaaaaa", "v1", "server.js"))).toBe(true);
  });

  itPosix("looks at one project only with --project, and refuses a name that is not a plain key", () => {
    const m = machine();
    const r = m.run(["--project", "padel_aaaaaaaaaaaa"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("padel_aaaaaaaaaaaa");
    expect(r.out).not.toContain("other_cccccccccccc");
    expect(m.run(["--project", "nothing_here"]).code).toBe(0);
    expect(m.run(["--project", "a; rm -rf /"]).code).toBe(2);
    expect(m.run(["--now"]).code).toBe(2);
  });

  itPosix("refuses to run as the Commercial worker", () => {
    const m = machine();
    const r = m.run([], { ORQ_WORKER_ID: "do-fra1-1" });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/Commercial worker's id/);
  });

  it("has Unix line endings and no command that removes anything", () => {
    const text = fs.readFileSync(script, "utf8");
    expect(text).not.toContain("\r");
    const code = text.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    // The removal commands appear only as text to print, never as a command the script runs.
    expect(code.match(/^\s*(docker rm|docker network rm|rm -r|iptables -w -D)/gm)).toBeNull();
  });
});
