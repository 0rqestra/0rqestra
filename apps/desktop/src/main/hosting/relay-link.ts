// One connection to the relay in the Live server (apps/live-server/src/hosting-relay.ts): the app's way to the hosting worker, and the
// worker's way to the apps. It signs in, hands over a renewed session in time and notices a dead connection. It never connects again by
// itself: the one that uses it decides when.

export interface RelaySocket {
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { reason?: string }) => void) | null;
  onerror: (() => void) | null;
}

export interface RelayLinkOptions {
  url: string;
  as: "app" | "worker";
  // The session's token now; asked for again at every ping, so a renewed one is passed on before the old one ends.
  getToken: () => Promise<string | null>;
  createSocket?: (url: string) => RelaySocket;
  onBytes: (bytes: Buffer) => void;
  // The relay's messages to the worker (an app has come or gone).
  onFrame?: (frame: Record<string, unknown>) => void;
  // The connection had been ready and is over: the relay's reason, "lost" or "no_answer".
  onEnd: (reason: string) => void;
  pingMs?: number;
  // How long to wait for the sign-in, and for each answer to a ping.
  timeoutMs?: number;
}

export class RelayLink {
  // Resolves when the relay has let this side in; rejects with the reason (one word) when it does not.
  readonly ready: Promise<void>;
  private socket: RelaySocket | null = null;
  private token: string | null = null;
  private isReady = false;
  private over = false;
  private pinging: ReturnType<typeof setInterval> | undefined;
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private settle: { resolve: () => void; reject: (e: Error) => void } = { resolve: () => undefined, reject: () => undefined };

  constructor(private readonly o: RelayLinkOptions) {
    this.ready = new Promise((resolve, reject) => (this.settle = { resolve, reject }));
    this.expect();
    void this.start();
  }

  send(bytes: Uint8Array): void {
    if (this.isReady && !this.over) this.write(bytes);
  }
  tell(frame: Record<string, unknown>): void {
    this.write(JSON.stringify(frame));
  }
  close(): void {
    this.finish("closed");
  }

  private async start(): Promise<void> {
    this.token = await this.o.getToken().catch(() => null);
    if (this.over) return;
    if (!this.token) return this.finish("not_signed_in");
    try {
      this.socket = (this.o.createSocket ?? ((url) => new WebSocket(url) as unknown as RelaySocket))(this.o.url);
    } catch {
      return this.finish("lost");
    }
    this.socket.binaryType = "arraybuffer";
    this.socket.onopen = () => this.signIn();
    this.socket.onmessage = ({ data }) => (typeof data === "string" ? this.heard(data) : this.over || this.o.onBytes(Buffer.from(data as ArrayBuffer)));
    this.socket.onclose = (e) => this.finish(e.reason || "lost");
    this.socket.onerror = () => undefined;
  }

  private signIn(): void {
    this.tell({ type: "auth", token: this.token, as: this.o.as });
  }

  private heard(text: string): void {
    if (this.over) return;
    let f: Record<string, unknown> | null = null;
    try {
      f = JSON.parse(text) as Record<string, unknown> | null;
    } catch {
      /* ended below */
    }
    if (typeof f?.type !== "string") return this.finish("bad_message");
    if (f.type === "pong") return clearTimeout(this.deadline);
    if (f.type !== "ready") return this.o.onFrame?.(f);
    if (this.isReady) return;
    this.isReady = true;
    clearTimeout(this.deadline);
    this.pinging = setInterval(() => void this.ping(), this.o.pingMs ?? 15_000);
    this.settle.resolve();
  }

  private async ping(): Promise<void> {
    this.tell({ type: "ping" });
    this.expect();
    const next = await this.o.getToken().catch(() => null);
    if (!next || next === this.token || this.over) return;
    this.token = next;
    this.signIn();
  }

  private expect(): void {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.finish("no_answer"), this.o.timeoutMs ?? 10_000);
  }

  private write(data: string | Uint8Array): void {
    try {
      this.socket?.send(data);
    } catch {
      /* the close handler ends it */
    }
  }

  private finish(reason: string): void {
    if (this.over) return;
    this.over = true;
    clearInterval(this.pinging);
    clearTimeout(this.deadline);
    try {
      this.socket?.close(1000);
    } catch {
      /* already closed */
    }
    if (this.isReady) this.o.onEnd(reason);
    else this.settle.reject(new Error(reason));
  }
}
