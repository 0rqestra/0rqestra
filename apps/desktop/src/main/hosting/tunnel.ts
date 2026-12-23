// Many connections over one: how a hosted project is reached without a public address. The app opens a stream for each request or live
// connection of the page; the hosting worker answers each as if it were a socket of its own (docs/hosting-plan.md). Used by both sides.
//
// A stream is an ordinary Duplex, so Node's own HTTP client and server run on it. Each side may have WINDOW bytes of a stream on their way
// and has to wait until the other side has read, so a slow page never fills anyone's memory and never holds up the other streams.
//
// Every message is one frame: the type (1 byte), the stream's number (4 bytes), and the rest.
// (Not HTTP/2: Electron 44's build of it sends freed memory when a response is written in several parts.)

import { Duplex } from "node:stream";

const OPEN = 1; // a header for the other side, in text
const DATA = 2;
const END = 3; // nothing more from this side
const RESET = 4; // the stream is gone
const CREDIT = 5; // this many bytes were read (4 bytes)

export const WINDOW = 256 * 1024;
export const MAX_STREAMS = 64;
const MAX_DATA = 32 * 1024;
const MAX_HEADER = 1024;
const NONE = Buffer.alloc(0);

export interface TunnelOptions {
  send: (frame: Buffer) => void;
  // The other side opened a stream. A side without this only opens them.
  onStream?: (stream: Duplex, header: string) => void;
  // The other side broke the rules: everything is ended, and the connection under the tunnel should be closed.
  onEnd: () => void;
}

class Stream extends Duplex {
  private credit = WINDOW;
  private waiting: { bytes: Buffer; done: () => void } | null = null;
  private inbox: Buffer[] = [];
  // Received and not yet reported as read, and the part of it that was read.
  private unread = 0;
  private read_ = 0;
  private wants = false;
  private sentEnd = false;
  private gotEnd = false;
  private deaf = false;

  constructor(private readonly send: (type: number, body?: Buffer) => void, private readonly gone: () => void) {
    super({ readableHighWaterMark: 65_536, writableHighWaterMark: 65_536 });
    // An end that nobody waits for is not a fault of the app: the ones who use the stream see it close.
    this.on("error", () => undefined);
  }

  // From the other side. False when it broke the rules.
  data(bytes: Buffer): boolean {
    this.unread += bytes.length;
    if (this.unread > WINDOW || this.gotEnd) return false;
    this.inbox.push(bytes);
    this.deliver();
    return true;
  }
  more(bytes: number): boolean {
    this.credit += bytes;
    this.flush();
    return this.credit <= WINDOW;
  }
  ended(): void {
    this.gotEnd = true;
    this.deliver();
  }
  // Gone at the other side. What it had already sent in full can still be read; what is written from now on is nobody's.
  reset(): void {
    this.deaf = true;
    if (this.gotEnd) return this.flush();
    this.destroy();
  }

  private deliver(): void {
    while (this.wants && this.inbox.length) {
      const bytes = this.inbox.shift()!;
      this.read_ += bytes.length;
      this.wants = false;
      if (this.push(bytes)) this.wants = true;
    }
    if (this.read_ >= WINDOW / 4 && !this.gotEnd && !this.destroyed) {
      const n = Buffer.alloc(4);
      n.writeUInt32BE(this.read_);
      this.unread -= this.read_;
      this.read_ = 0;
      this.send(CREDIT, n);
    }
    if (this.gotEnd && !this.inbox.length && !this.readableEnded) this.push(null);
  }

  private flush(): void {
    const w = this.waiting;
    if (!w) return;
    while (w.bytes.length && this.credit > 0 && !this.deaf) {
      const n = Math.min(w.bytes.length, this.credit, MAX_DATA);
      this.credit -= n;
      this.send(DATA, w.bytes.subarray(0, n));
      w.bytes = w.bytes.subarray(n);
    }
    if (w.bytes.length && !this.deaf) return;
    this.waiting = null;
    w.done();
  }

  override _read(): void {
    this.wants = true;
    this.deliver();
  }
  override _write(bytes: Buffer, _encoding: BufferEncoding, done: () => void): void {
    this.waiting = { bytes, done };
    this.flush();
  }
  override _final(done: () => void): void {
    this.sentEnd = true;
    if (!this.deaf) this.send(END);
    done();
  }
  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    this.inbox = [];
    this.waiting = null;
    if (!this.deaf && !(this.sentEnd && this.gotEnd)) this.send(RESET);
    this.gone();
    done(error);
  }
  // As a socket has it, and as Node's HTTP client and server expect: closed once what was written has gone.
  destroySoon(): void {
    if (this.writable) this.end();
    if (this.writableFinished) this.destroy();
    else this.once("finish", () => this.destroy());
  }
}

export class Tunnel {
  private readonly streams = new Map<number, Stream>();
  private last = 0;
  private closed = false;

  constructor(private readonly o: TunnelOptions) {}

  get size(): number {
    return this.streams.size;
  }

  open(header: string): Duplex {
    if (this.closed) throw new Error("The tunnel is closed.");
    if (this.streams.size >= MAX_STREAMS) throw new Error("Too many connections at once.");
    const id = ++this.last;
    this.frame(OPEN, id, Buffer.from(header));
    return this.add(id);
  }

  receive(frame: Buffer): void {
    if (this.closed) return;
    if (frame.length < 5 || !this.take(frame[0]!, frame.readUInt32BE(1), frame.subarray(5))) {
      this.close();
      this.o.onEnd();
    }
  }

  close(): void {
    this.closed = true;
    for (const s of [...this.streams.values()]) s.destroy();
  }

  private take(type: number, id: number, body: Buffer): boolean {
    if (type === OPEN) {
      if (!this.o.onStream || id <= this.last || body.length > MAX_HEADER) return false;
      this.last = id;
      if (this.streams.size >= MAX_STREAMS) this.frame(RESET, id);
      else this.o.onStream(this.add(id), body.toString());
      return true;
    }
    // A stream that is gone here may still have frames on their way.
    const s = this.streams.get(id);
    if (type === DATA) return s?.data(body) ?? true;
    if (type === CREDIT) return body.length === 4 && (s?.more(body.readUInt32BE(0)) ?? true);
    if (type === END) s?.ended();
    else if (type === RESET) s?.reset();
    else return false;
    return true;
  }

  private add(id: number): Stream {
    const s = new Stream((type, body) => this.frame(type, id, body), () => this.streams.delete(id));
    this.streams.set(id, s);
    return s;
  }

  private frame(type: number, id: number, body: Buffer = NONE): void {
    if (this.closed) return;
    const out = Buffer.allocUnsafe(5 + body.length);
    out[0] = type;
    out.writeUInt32BE(id, 1);
    body.copy(out, 5);
    this.o.send(out);
  }
}
