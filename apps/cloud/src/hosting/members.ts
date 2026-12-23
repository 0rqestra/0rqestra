// The hosting worker's end of the way in for a project's members: it keeps one connection out to the relay in the Live server, and hands
// every app's streams to the gateway, which decides. Nothing on this machine is opened to the internet for it.

import { RelayLink } from "../../../desktop/src/main/hosting/relay-link";
import { Tunnel } from "../../../desktop/src/main/hosting/tunnel";
import type { HostingGateway } from "./gateway";

export interface MembersOptions {
  url: string;
  getToken: () => Promise<string | null>;
  gateway: Pick<HostingGateway, "member">;
  log: (line: string) => void;
  // The first wait before it connects again (default 1 second); doubled for each failure, up to 30 seconds.
  retryMs?: number;
}

// Returns what stops it.
export function serveMembers(o: MembersOptions): () => void {
  const apps = new Map<number, Tunnel>();
  let link: RelayLink | null = null;
  let timer: NodeJS.Timeout | undefined;
  let failures = 0;
  let said = "";
  let stopped = false;

  const come = (to: RelayLink, channel: number, user: string): void => {
    const number = Buffer.alloc(4);
    number.writeUInt32BE(channel);
    apps.set(channel, new Tunnel({
      send: (frame) => to.send(Buffer.concat([number, frame])),
      onStream: (stream, header) => o.gateway.member(stream, user, header),
      onEnd: () => to.tell({ type: "drop", channel }),
    }));
  };
  const leave = (channel: number): void => {
    apps.get(channel)?.close();
    apps.delete(channel);
  };

  const again = (reason: string): void => {
    for (const channel of [...apps.keys()]) leave(channel);
    if (stopped) return;
    // Said once, not at every attempt.
    if (said !== reason) o.log(`hosting relay: not reached (${reason}); trying again`);
    said = reason;
    timer = setTimeout(connect, Math.min(30_000, (o.retryMs ?? 1_000) * 2 ** failures++) * (0.5 + Math.random() / 2));
  };

  function connect(): void {
    const mine: RelayLink = new RelayLink({
      url: o.url,
      as: "worker",
      getToken: o.getToken,
      onFrame: (f) => {
        if (f.type === "open") come(mine, Number(f.channel), String(f.user));
        else if (f.type === "gone") leave(Number(f.channel));
      },
      onBytes: (b) => {
        if (b.length > 4) apps.get(b.readUInt32BE(0))?.receive(b.subarray(4));
      },
      onEnd: again,
    });
    link = mine;
    mine.ready.then(() => {
      failures = 0;
      said = "";
      o.log("hosting relay: connected; members reach their projects through it");
    }, (e: Error) => again(e.message));
  }
  connect();

  return () => {
    stopped = true;
    clearTimeout(timer);
    link?.close();
  };
}
