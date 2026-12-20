// The Share action: a plan is made first and shown, then sent by id. The window never sends a plan of its own: only one this service made,
// so what is sent is exactly what the person saw. Plans are kept in memory and expire.

import crypto from "node:crypto";
import type { ShareOutcome, SharePlan, ShareTransport } from "./transport";

const KEEP = 20;
const EXPIRES_MS = 10 * 60_000;

export class ShareService {
  private readonly plans = new Map<string, { plan: SharePlan; transport: ShareTransport; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  // The transport says whether Share is available; the plan lists what would be shared, copies nothing.
  prepare(transport: ShareTransport, paths: string[]): { id: string; plan: SharePlan; receives: ShareTransport["receives"] } {
    const available = transport.available();
    if (!available.ok) throw new Error(available.reason);
    const plan = transport.plan(paths);
    const id = crypto.randomUUID();
    this.plans.set(id, { plan, transport, at: this.now() });
    for (const [key, p] of [...this.plans]) if (this.now() - p.at > EXPIRES_MS || this.plans.size > KEEP) this.plans.delete(key);
    return { id, plan, receives: transport.receives };
  }

  async send(id: unknown): Promise<ShareOutcome> {
    const entry = typeof id === "string" ? this.plans.get(id) : undefined;
    if (!entry || this.now() - entry.at > EXPIRES_MS) throw new Error("Review what will be shared again before sharing.");
    this.plans.delete(id as string);
    return entry.transport.send(entry.plan);
  }
}
