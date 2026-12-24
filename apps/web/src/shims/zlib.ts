// zlib in the web app. Compressing and the synchronous calls stay desktop only (desktop-only.ts). inflateRaw, the
// asynchronous one, uses the browser's own DecompressionStream, so "Import chat" can unpack the zip of a data export
// from Claude or ChatGPT here too.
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

export default { ...desktopOnly, inflateRaw };
