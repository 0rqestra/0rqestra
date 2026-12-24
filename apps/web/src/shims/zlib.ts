// zlib in the web app. Compressing and the synchronous calls stay desktop only (desktop-only.ts). inflateRaw, the
// asynchronous one, uses the browser's own DecompressionStream, so "Import chat" can unpack the zip of a data export
// from Claude or ChatGPT here too, and crc32 lets the app write a Word document (a zip of stored files).
import { Buffer } from "./buffer";
import desktopOnly from "./desktop-only";

export * from "./desktop-only";

type Callback = (error: Error | null, result?: Buffer) => void;

// Unpacks raw deflate data, as Node's zlib.inflateRaw: past options.maxOutputLength it stops with a RangeError.
export function inflateRaw(data: Uint8Array, options: { maxOutputLength?: number } | Callback, callback?: Callback): void {
  const done = (typeof options === "function" ? options : callback) as Callback;
  const max = typeof options === "object" && options?.maxOutputLength ? options.maxOutputLength : Infinity;
  unpack(data, max).then((result) => done(null, result), (error: unknown) => done(error instanceof Error ? error : new Error(String(error))));
}

async function unpack(data: Uint8Array, max: number): Promise<Buffer> {
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new RangeError("Cannot create a Buffer larger than maxOutputLength.");
    }
    parts.push(value);
  }
  return Buffer.concat(parts, total);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

// CRC-32 as Node's zlib.crc32 (the zip of a Word document needs it).
export function crc32(data: Uint8Array | string, value = 0): number {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let c = (value ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export default { ...desktopOnly, inflateRaw, crc32 };
