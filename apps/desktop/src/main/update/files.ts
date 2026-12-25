import fsp from "node:fs/promises";
import path from "node:path";

// Where each update download is saved. Kept free of Electron so it can be tested with real files.
//
// Earlier attempts leave files in the updates folder, and Windows cannot delete a file that is still open: an
// installer from an earlier attempt that is still running, or an antivirus program scanning a fresh download.
// Up to 0.2.28 the whole folder was deleted first, so one locked file stopped the update with
// "EBUSY: resource busy or locked, unlink …\updates\0rqestra_0.2.28_x64-setup.exe". Now leftovers are deleted
// where possible and skipped where not, and each download is saved in a new folder of its own.

export type Remove = (target: string) => Promise<void>;

// fs.rm retries EBUSY and EPERM itself (here twice, after 200 and 400 ms), which covers a short antivirus scan.
const removeEntry: Remove = (target) => fsp.rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });

// Returns a new, empty folder inside `directory` for the next download.
export async function prepareDownloadFolder(directory: string, remove: Remove = removeEntry): Promise<string> {
  await fsp.mkdir(directory, { recursive: true });
  const leftovers = await fsp.readdir(directory).catch(() => [] as string[]);
  await Promise.all(leftovers.map((entry) => remove(path.join(directory, entry)).catch(() => undefined)));
  return fsp.mkdtemp(path.join(directory, "download-"));
}
