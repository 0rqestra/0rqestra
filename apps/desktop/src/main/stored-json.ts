import fs from "node:fs";
import path from "node:path";
import { replaceFile } from "./team/workspace";

// The app's own JSON files. A store that reads its file, changes it and writes it whole must not take a file it could
// not read for an empty one: that write would erase everything in it.

// The file's text, or undefined when there is no file. Throws when it is there but cannot be read right now (held by
// another program on Windows, say): the caller must then not write it.
export function readStoredText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`${path.basename(file)} could not be read right now, so nothing was changed. Try again.`, { cause: error });
  }
}

// The file's value, or undefined when there is no file. A damaged file is moved aside first, so its contents can be
// recovered by hand; when that fails it throws, like a file that cannot be read.
export function readStored(file: string): unknown {
  const text = readStoredText(file);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    fs.renameSync(file, `${file}.unreadable-${Date.now()}`);
    return undefined;
  }
}

// Written whole or not at all: an app stopped in the middle leaves the earlier file.
export function writeStored(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceFile(file, (temp) => fs.writeFileSync(temp, text, { flag: "wx", mode: 0o600 }));
}
