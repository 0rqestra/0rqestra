// The worker's own Supabase Auth session. The worker is an Auth user made for it alone; Supabase signs its tokens
// with the project's current signing key (asymmetric), and the access token hook (cloud_access_token_hook,
// 20261216100000_cloud_production.sql) gives a registered worker the role cloud_worker. No shared JWT secret is
// needed, so the project's legacy secret can stay revoked. A token lasts the project's JWT expiry (one hour by
// default) and is renewed before it runs out; revoking the worker ends its sessions, so it cannot be renewed.

export interface WorkerClaims {
  role: string;
  worker_id?: string;
  worker_until?: number;
  exp?: number;
}

export function claimsOf(token: string): WorkerClaims | null {
  try {
    const c = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as WorkerClaims;
    return c && typeof c === "object" && typeof c.role === "string" ? c : null;
  } catch {
    return null;
  }
}

// Why a token is not one this worker may work with, or null when it is.
// A worker has one of two roles: cloud_worker (Commercial: cloud runs) or hosting_worker (Dev: hosting only, 20261222110000_dev_hosting_worker.sql).
export type WorkerRole = "cloud_worker" | "hosting_worker";
export function tokenProblem(token: string, workerId: string, role: WorkerRole = "cloud_worker"): string | null {
  const c = claimsOf(token);
  const hook = role === "cloud_worker" ? "public.cloud_access_token_hook" : "public.hosting_access_token_hook";
  const register = role === "cloud_worker" ? "admin_cloud_worker_register" : "admin_hosting_worker_register";
  if (!c) return "Supabase Auth gave a token the worker cannot read.";
  if (c.role !== role) {
    return c.role === "anon"
      ? `This worker is revoked or its registration has run out (${register}).`
      : `Signed in, but the token's role is "${c.role}", not "${role}": turn on the access token hook (${hook}) and register the worker.`;
  }
  if (c.worker_id !== workerId) return `The account is registered as worker "${String(c.worker_id)}", not "${workerId}".`;
  return null;
}

interface Grant {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
}

export class WorkerSession {
  private access = "";
  private refresh = "";
  private expiresAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly o: {
    url: string;
    apiKey: string;
    email: string;
    password: string;
    workerId: string;
    // The role the token must carry. Default: cloud_worker.
    role?: WorkerRole;
    fetch?: typeof fetch;
    now?: () => number;
    log?: (line: string) => void;
    // How long before expiry the token is renewed, and how long to wait after a failed renewal.
    earlyMs?: number;
    retryMs?: number;
  }) {}

  // The token to send now.
  current(): string {
    return this.access;
  }

  claims(): WorkerClaims | null {
    return this.access ? claimsOf(this.access) : null;
  }

  // Days until the worker's registration ends (from the token), or null.
  daysLeft(): number | null {
    const until = this.claims()?.worker_until;
    return typeof until === "number" ? (until * 1000 - this.now()) / 86_400_000 : null;
  }

  // Signs in, and throws unless the token is this worker's cloud_worker token. Then keeps it fresh.
  async start(): Promise<void> {
    await this.grant("password", { email: this.o.email, password: this.o.password });
    const problem = tokenProblem(this.access, this.o.workerId, this.o.role);
    if (problem) {
      this.access = "";
      throw new Error(problem);
    }
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // Renews the token: with the refresh token, or by signing in again when that no longer works.
  async renew(): Promise<void> {
    try {
      await this.grant("refresh_token", { refresh_token: this.refresh });
    } catch {
      await this.grant("password", { email: this.o.email, password: this.o.password });
    }
    const problem = tokenProblem(this.access, this.o.workerId, this.o.role);
    if (problem) throw new Error(problem);
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private schedule(delay?: number): void {
    if (this.stopped) return;
    const wait = delay ?? Math.max(5_000, this.expiresAt - this.now() - (this.o.earlyMs ?? 300_000));
    this.timer = setTimeout(() => {
      this.renew().then(
        () => this.schedule(),
        (e: unknown) => {
          this.o.log?.(`could not renew the worker's session: ${e instanceof Error ? e.message.slice(0, 200) : "unknown"}`);
          this.schedule(this.o.retryMs ?? 30_000);
        },
      );
    }, wait);
    this.timer.unref?.();
  }

  private async grant(type: "password" | "refresh_token", body: Record<string, string>): Promise<void> {
    const res = await (this.o.fetch ?? fetch)(`${this.o.url.replace(/\/+$/, "")}/auth/v1/token?grant_type=${type}`, {
      method: "POST",
      headers: { apikey: this.o.apiKey, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    // Never the answer's text: on success it holds the tokens.
    if (!res.ok) throw new Error(`Supabase Auth refused the worker's ${type === "password" ? "sign-in" : "renewal"} (${res.status}).`);
    const g = (await res.json()) as Grant;
    if (typeof g.access_token !== "string" || typeof g.refresh_token !== "string") throw new Error("Supabase Auth gave no token.");
    this.access = g.access_token;
    this.refresh = g.refresh_token;
    const seconds = typeof g.expires_in === "number" && g.expires_in > 0 ? g.expires_in : 3600;
    this.expiresAt = this.now() + seconds * 1000;
  }
}
