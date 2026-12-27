import crypto from "node:crypto";
import { RemoteWorkspaceError, type ChangesPage, type RemoteFile, type SyncBackend, type SyncChange } from "./remote-workspace";
import { builtinExclusion, safeRelPath } from "./sync-policy";

// An in-memory shared workspace that follows the same rules as the workspace server and the database (ordered log,
// versions checked on every change, operation ids, idempotent retries), with faults injected on purpose: `down` is an
// outage, `fault` throws at a stage, `duplicate` replays events. Used by the sync tests and by the two-computer test
// of a shared project (team/two-computers.test.ts).

const sha = (d: Buffer | string) => crypto.createHash("sha256").update(d).digest("hex");

export class MemoryWorkspace {
  files = new Map<string, { sha256: string; data: Buffer; by: string }>();
  // Every version ever stored, by hash (history and restore, phase 6).
  stored = new Map<string, Buffer>();
  log: SyncChange[] = [];
  seq = 0;
  oldest = 1;
  denied = new Set<string>();
  readOnly = new Set<string>();
  down = false;
  ops = new Map<string, number>();
  // Fault injection: called before/after each operation; may throw.
  fault: ((stage: string, info: Record<string, unknown>) => void) | null = null;
  // Duplicate each page's events (as a flaky network or replay might).
  duplicate = false;

  private record(e: Omit<SyncChange, "seq">): number {
    for (const f of this.files.values()) this.stored.set(f.sha256, f.data);
    this.seq++;
    this.log.push({ ...e, seq: this.seq });
    if (e.opId) this.ops.set(e.opId, this.seq);
    return this.seq;
  }

  prune(keepLast: number): void {
    this.log = this.log.slice(-keepLast);
    this.oldest = this.log[0]?.seq ?? this.seq + 1;
  }

  client(user: string): SyncBackend {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the returned object's methods are not arrow functions
    const ws = this;
    const gate = (write: boolean) => {
      if (ws.down) throw new RemoteWorkspaceError("unavailable", "down");
      if (ws.denied.has(user)) throw new RemoteWorkspaceError("forbidden", "Your access has ended.");
      if (write && ws.readOnly.has(user)) throw new RemoteWorkspaceError("forbidden", "Viewers cannot change it.");
    };
    const refuse = (p: string) => {
      if (!safeRelPath(p) || builtinExclusion(p)) throw new RemoteWorkspaceError("bad_request", "Refused path.");
    };
    return {
      kind: "remote",
      async list(): Promise<RemoteFile[]> {
        gate(false);
        return [...ws.files].map(([p, f]) => ({ path: p, size: f.data.length, sha256: f.sha256, updatedAt: "", updatedBy: f.by }));
      },
      async get(rel) {
        gate(false);
        return ws.files.get(rel)!.data;
      },
      async put() {
        throw new Error("phase 3 path not used");
      },
      async remove() {
        throw new Error("phase 3 path not used");
      },
      async changes(since: number, limit = 500): Promise<ChangesPage> {
        gate(false);
        if (since > ws.seq || (since < ws.seq && since + 1 < ws.oldest)) return { head: ws.seq, oldest: ws.oldest, resync: true, events: [], last: 0 };
        let events = ws.log.filter((e) => e.seq > since).slice(0, limit);
        if (ws.duplicate) events = [...events, ...events.map((e) => ({ ...e }))].sort((a, b) => a.seq - b.seq);
        return { head: ws.seq, oldest: ws.oldest, resync: false, events, last: events.reduce((n, e) => Math.max(n, e.seq), 0) };
      },
      async getVersion(rel, want) {
        gate(false);
        ws.fault?.("fetch", { rel, want });
        const f = ws.files.get(rel);
        if (!f) throw new RemoteWorkspaceError("not_found", "gone");
        return { data: f.data, sha256: f.sha256 };
      },
      async storedVersion(_rel, want) {
        gate(false);
        const d = ws.stored.get(want) ?? [...ws.files.values()].find((f) => f.sha256 === want)?.data;
        if (!d) throw new RemoteWorkspaceError("not_found", "no longer kept");
        return d;
      },
      async putOp(rel, data, base, opId) {
        gate(true);
        refuse(rel);
        ws.fault?.("put:before", { rel, opId });
        if (ws.ops.has(opId)) return { sha256: sha(data), seq: ws.ops.get(opId)! };
        const cur = ws.files.get(rel);
        if ((base === null && cur) || (base !== null && cur?.sha256 !== base)) throw new RemoteWorkspaceError("conflict", "changed", cur?.sha256 ?? null);
        ws.files.set(rel, { sha256: sha(data), data: Buffer.from(data), by: user });
        const seq = ws.record({ opId, kind: "put", path: rel, from: null, sha256: sha(data), base: cur?.sha256 ?? null, size: data.length, actor: user });
        ws.fault?.("put:after", { rel, opId });
        return { sha256: sha(data), seq };
      },
      async removeOp(rel, base, opId) {
        gate(true);
        if (ws.ops.has(opId)) return { seq: ws.ops.get(opId)! };
        const cur = ws.files.get(rel);
        if (!cur) return { seq: null };
        if (cur.sha256 !== base) throw new RemoteWorkspaceError("conflict", "changed", cur.sha256);
        ws.files.delete(rel);
        return { seq: ws.record({ opId, kind: "delete", path: rel, from: null, sha256: null, base, size: null, actor: user }) };
      },
      async renameOp(from, to, base, opId) {
        gate(true);
        refuse(to);
        if (ws.ops.has(opId)) return { seq: ws.ops.get(opId)! };
        const cur = ws.files.get(from);
        if (!cur || cur.sha256 !== base) throw new RemoteWorkspaceError("conflict", "changed", cur?.sha256 ?? null);
        if (ws.files.has(to)) throw new RemoteWorkspaceError("conflict", "exists", ws.files.get(to)!.sha256);
        ws.files.delete(from);
        ws.files.set(to, cur);
        return { seq: ws.record({ opId, kind: "rename", path: to, from, sha256: base, base, size: cur.data.length, actor: user }) };
      },
    };
  }

  // A teammate's (or a tampered server's) change written straight into the log.
  inject(e: Omit<SyncChange, "seq">, data?: Buffer): void {
    if (data && e.sha256) this.files.set(e.path, { sha256: e.sha256, data, by: e.actor ?? "x" });
    this.record(e);
  }
}
