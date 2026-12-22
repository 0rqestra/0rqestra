import { createHash } from "node:crypto";

// The worker's own firewall for a run's network. The container's network has no route out (internal), but the worker
// itself is reachable from it on every address it has: the egress proxy and the package mirror, and also anything
// else that listens on the worker (a database, SSH, the metadata service of a cloud provider through the worker).
// These rules let the run's bridge reach the worker only on the given ports, and answers to connections the worker
// made itself (previews); everything else from the bridge to the worker is dropped. Needs root (iptables).

export type IptablesRun = (args: string[]) => Promise<{ code: number | null; stderr: string; stdout?: string }>;

// A short, fixed bridge name per run (Linux allows 15 characters), set when the network is created.
export function bridgeName(runId: string): string {
  return `orqb-${createHash("sha256").update(runId).digest("hex").slice(0, 10)}`;
}

// The rules, in the order they are inserted (each goes to the top of INPUT, so the last one inserted is checked first).
export function firewallRules(bridge: string, ports: number[]): string[][] {
  if (!/^[a-z0-9-]{1,15}$/.test(bridge)) throw new Error("Invalid bridge name.");
  const open = [...new Set(ports)].filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
  return [
    ["INPUT", "-i", bridge, "-j", "DROP"],
    ...open.map((p) => ["INPUT", "-i", bridge, "-p", "tcp", "--dport", String(p), "-j", "ACCEPT"]),
    ["INPUT", "-i", bridge, "-m", "conntrack", "--ctstate", "ESTABLISHED,RELATED", "-j", "ACCEPT"],
  ];
}

export class RunFirewall {
  private applied: string[][] = [];

  constructor(private readonly iptables: IptablesRun, private readonly bridge: string, private readonly ports: number[]) {}

  // Removes every INPUT rule for this bridge, whoever set it: a worker that was killed leaves its rules behind, and
  // a later attempt of the same run (same bridge name) must not keep the ports that worker opened.
  static async clear(iptables: IptablesRun, bridge: string): Promise<number> {
    if (!/^[a-z0-9-]{1,15}$/.test(bridge)) throw new Error("Invalid bridge name.");
    const list = await iptables(["-w", "-S", "INPUT"]);
    let removed = 0;
    for (const line of (list.stdout ?? "").split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts[0] !== "-A" || parts[1] !== "INPUT") continue;
      const i = parts.indexOf("-i");
      if (i < 0 || parts[i + 1] !== bridge) continue;
      if ((await iptables(["-w", "-D", ...parts.slice(1)])).code === 0) removed++;
    }
    return removed;
  }

  async apply(): Promise<void> {
    await RunFirewall.clear(this.iptables, this.bridge);
    for (const rule of firewallRules(this.bridge, this.ports)) {
      const r = await this.iptables(["-w", "-I", ...rule]);
      if (r.code !== 0) {
        await this.remove();
        throw new Error(`Could not set the run's firewall: ${r.stderr.trim().slice(0, 300)}`);
      }
      this.applied.push(rule);
    }
  }

  async remove(): Promise<void> {
    for (const rule of this.applied.reverse()) await this.iptables(["-w", "-D", ...rule]);
    this.applied = [];
  }
}
