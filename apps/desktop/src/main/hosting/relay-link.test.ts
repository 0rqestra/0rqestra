import { describe, expect, it } from "vitest";
import { RelayLink, type RelaySocket } from "./relay-link";

// The rest of it is tested with the real relay (apps/live-server/src/hosting.e2e.test.mjs).

function link() {
  const sent: string[] = [];
  const ends: string[] = [];
  const frames: Record<string, unknown>[] = [];
  const socket: RelaySocket = { binaryType: "", send: (d) => void sent.push(String(d)), close: () => undefined, onopen: null, onmessage: null, onclose: null, onerror: null };
  const it = new RelayLink({ url: "wss://relay.test/v1/hosting", as: "worker", getToken: () => Promise.resolve("t"), createSocket: () => socket, onBytes: () => undefined, onFrame: (f) => void frames.push(f), onEnd: (r) => void ends.push(r) });
  const says = (data: string) => socket.onmessage?.({ data });
  return { it, sent, ends, frames, socket, says };
}

describe("a connection to the relay", () => {
  it("signs in, and passes on what the relay says", async () => {
    const l = link();
    await new Promise((r) => setTimeout(r, 0));
    l.socket.onopen?.();
    expect(JSON.parse(l.sent[0]!)).toEqual({ type: "auth", token: "t", as: "worker" });
    l.says('{"type":"ready"}');
    await l.it.ready;
    l.says('{"type":"open","channel":1,"user":"u"}');
    expect(l.frames).toEqual([{ type: "open", channel: 1, user: "u" }]);
    l.it.close();
  });

  // It runs in the hosting worker, where an error nobody catches would stop every project's supervision.
  it.each(["not json", "null", "[]", '"ready"'])("ends, and throws nothing, when it cannot read what the relay says: %s", async (text) => {
    const l = link();
    await new Promise((r) => setTimeout(r, 0));
    l.says('{"type":"ready"}');
    await l.it.ready;
    expect(() => l.says(text)).not.toThrow();
    expect(l.ends).toEqual(["bad_message"]);
    expect(l.frames).toEqual([]);
  });
});
