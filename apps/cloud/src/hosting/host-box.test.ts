import { describe, expect, it } from "vitest";
import { detectHosting } from "./detect";
import { buildArgs, clampLimits, containerName, HOST_CEILING, HOST_DEFAULTS, networkArgs, serveArgs } from "./host-box";

const node = detectHosting({ packageJson: { scripts: { start: "node server.js" } }, files: ["package.json", "server.js"] });
const input = { project: "padel", version: 3, folder: "/srv/hosting/padel/v3", limits: HOST_DEFAULTS, user: "1000:1000" };

describe("how a hosted project's container is made", () => {
  it("locks it down the way a run is locked, and gives it no way out and no published port", () => {
    const a = serveArgs(input, node);
    for (const flag of ["--read-only", "--init"]) expect(a).toContain(flag);
    expect(a.join(" ")).toContain("--cap-drop ALL --security-opt no-new-privileges --user 1000:1000");
    expect(a.join(" ")).toContain("--network orq-hnet-padel");
    expect(a.join(" ")).toContain("-v /srv/hosting/padel/v3:/app:ro");
    expect(a.join(" ")).toContain("--memory 512m --memory-swap 512m");
    expect(a.join(" ")).toContain("--cpus 0.5");
    expect(a.join(" ")).toContain("--pids-limit 128");
    for (const bad of ["--privileged", "-p", "--publish", "-P", "--network=host", "host", "--pid", "--cap-add"]) expect(a).not.toContain(bad);
    expect(a.slice(a.indexOf("node:22-bookworm"))).toEqual(["node:22-bookworm", "npm", "run", "start"]);
    expect(a).toContain("PORT=3000");
    expect(containerName("padel", 3)).toBe("orq-host-padel-v3");
  });

  it("puts the project on an internal network of its own", () => {
    expect(networkArgs("padel")).toEqual(["network", "create", "--internal", "--label", "dev.orqestra.host=1", "--label", "dev.orqestra.project=padel", "orq-hnet-padel"]);
  });

  it("builds in a throwaway container with no network unless one is given, and with the files writable only there", () => {
    const b = buildArgs(input, ["npm", "ci"], undefined);
    expect(b.join(" ")).toContain("--rm");
    expect(b.join(" ")).toContain("--network none");
    expect(b.join(" ")).toContain("-v /srv/hosting/padel/v3:/app ");
    expect(b.join(" ")).not.toContain(":ro");
    expect(b.slice(-2)).toEqual(["npm", "ci"]);
    expect(buildArgs(input, ["npm", "ci"], "orq-mirror").join(" ")).toContain("--network orq-mirror");
  });

  it("uses gVisor when asked, and refuses a plan with nothing to start", () => {
    expect(serveArgs({ ...input, runtime: "runsc" }, node).join(" ")).toContain("--runtime runsc");
    expect(() => serveArgs(input, detectHosting({ packageJson: null, files: ["index.html"] }))).toThrow(/without a container/);
  });

  it("never lets a project ask for more than the ceiling, and ignores nonsense", () => {
    expect(clampLimits({ memoryMb: 999_999, cpus: 64, pids: 1e9, tmpMb: 1e6, diskMb: 1e9 })).toEqual(HOST_CEILING);
    expect(clampLimits({ memoryMb: -1, cpus: Number.NaN, pids: 0 })).toEqual(HOST_DEFAULTS);
    expect(clampLimits({ memoryMb: 256 }).memoryMb).toBe(256);
    expect(clampLimits()).toEqual(HOST_DEFAULTS);
  });
});
