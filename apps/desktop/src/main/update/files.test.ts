import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareDownloadFolder } from "./files.js";

const roots: string[] = [];
async function updatesFolder(): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "orq-update-"));
  roots.push(root);
  return path.join(root, "updates");
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fsp.rm(root, { recursive: true, force: true })));
});

describe("the folder an update is downloaded to", () => {
  it("creates the updates folder and a new, empty folder inside it", async () => {
    const updates = await updatesFolder();
    const folder = await prepareDownloadFolder(updates);
    expect(path.dirname(folder)).toBe(updates);
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it("deletes what earlier attempts left behind", async () => {
    const updates = await updatesFolder();
    await fsp.mkdir(path.join(updates, "download-old"), { recursive: true });
    await fsp.writeFile(path.join(updates, "download-old", "0rqestra_0.2.29_x64-setup.exe"), "an earlier download");
    await fsp.writeFile(path.join(updates, "0rqestra_0.2.28_x64-setup.exe"), "saved by 0.2.28 and older");
    const folder = await prepareDownloadFolder(updates);
    expect(fs.readdirSync(updates)).toEqual([path.basename(folder)]);
  });

  it("skips a file that Windows keeps locked, and still saves the download in a folder of its own", async () => {
    // What 0.2.26 hit: EBUSY on a setup file that an installer or a virus scan still had open.
    const updates = await updatesFolder();
    await fsp.mkdir(updates, { recursive: true });
    const locked = path.join(updates, "0rqestra_0.2.28_x64-setup.exe");
    await fsp.writeFile(locked, "in use");
    const tried: string[] = [];
    const remove = async (target: string) => {
      tried.push(target);
      throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${target}'`), { code: "EBUSY" });
    };
    const folder = await prepareDownloadFolder(updates, remove);
    expect(tried).toEqual([locked]);
    expect(fs.existsSync(locked)).toBe(true);
    expect(path.dirname(folder)).toBe(updates);
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it("gives every download a different folder, even when nothing could be deleted", async () => {
    const updates = await updatesFolder();
    const keepAll = async () => undefined;
    const first = await prepareDownloadFolder(updates, keepAll);
    const second = await prepareDownloadFolder(updates, keepAll);
    expect(first).not.toBe(second);
    expect(fs.readdirSync(updates).sort()).toEqual([path.basename(first), path.basename(second)].sort());
  });
});
