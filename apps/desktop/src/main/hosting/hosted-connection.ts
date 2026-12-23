// This computer's connection to hosted projects: one for all their windows, made when a window first asks for something, and again after it broke.

import type { Duplex } from "node:stream";
import { RelayLink, type RelayLinkOptions } from "./relay-link";
import { Tunnel } from "./tunnel";

export type HostedConnectionOptions = Pick<RelayLinkOptions, "url" | "getToken" | "createSocket" | "pingMs" | "timeoutMs">;

export class HostedConnection {
  private current: { link: RelayLink; tunnel: Tunnel } | null = null;

  constructor(private readonly o: HostedConnectionOptions) {}

  // A connection to one project, for one request or one live connection. Rejects with why there is none (a word, see door.ts).
  async open(owner: string, project: string): Promise<Duplex> {
    const c = (this.current ??= this.connect());
    await c.link.ready;
    return c.tunnel.open(JSON.stringify({ owner, project }));
  }

  close(): void {
    this.current?.link.close();
  }

  private connect(): { link: RelayLink; tunnel: Tunnel } {
    const tunnel: Tunnel = new Tunnel({ send: (frame) => link.send(frame), onEnd: () => link.close() });
    const ended = (): void => {
      tunnel.close();
      if (this.current === c) this.current = null;
    };
    const link = new RelayLink({ ...this.o, as: "app", onBytes: (bytes) => tunnel.receive(bytes), onEnd: ended });
    const c = { link, tunnel };
    link.ready.catch(ended);
    return c;
  }
}
