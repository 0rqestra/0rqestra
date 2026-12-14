import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// A hard disk limit for a run: its folder is a file system of its own (an ext4 image, mounted through a loop device),
// so a command that writes more than the run may gets "no space left" from the kernel, however fast it writes. The
// size watch in run-box.ts stays as well, for a clear message. Needs root (mount); without it the worker falls back
// to the watch alone and says so in its log.

export type Exec = (file: string, args: string[]) => Promise<{ code: number | null; stderr: string }>;

export const execFile: Exec = (file, args) =>
  new Promise((resolve) => {
    const child = spawn(file, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (b: Buffer) => { if (stderr.length < 10_000) stderr += b.toString("utf8"); });
    child.on("error", (e) => resolve({ code: 1, stderr: e.message }));
    child.on("close", (code) => resolve({ code, stderr }));
  });

export class LoopDisk {
  readonly image: string;
  readonly mountPoint: string;
  private mounted = false;

  // `root` is the run's own folder on the worker; the image and the mount point are made inside it.
  constructor(root: string, private readonly sizeMb: number, private readonly exec: Exec = execFile) {
    this.image = path.join(root, "disk.img");
    this.mountPoint = path.join(root, "disk");
  }

  // Makes and mounts the file system; the run's files go in a folder inside it (not its root, which holds lost+found).
  async create(owner: { uid: number; gid: number }): Promise<string> {
    if (!Number.isInteger(this.sizeMb) || this.sizeMb < 16) throw new Error("Invalid disk size.");
    fs.mkdirSync(this.mountPoint, { recursive: true, mode: 0o700 });
    const steps: [string, string[]][] = [
      ["fallocate", ["-l", `${this.sizeMb}M`, this.image]],
      ["mkfs.ext4", ["-q", "-F", "-m", "0", "-E", `root_owner=${owner.uid}:${owner.gid}`, this.image]],
      ["mount", ["-o", "loop,nosuid,nodev", this.image, this.mountPoint]],
    ];
    for (const [file, args] of steps) {
      const r = await this.exec(file, args);
      if (r.code !== 0) {
        await this.destroy();
        throw new Error(`Could not make the run's disk (${file}): ${r.stderr.trim().slice(0, 300)}`);
      }
      if (file === "mount") this.mounted = true;
    }
    const work = path.join(this.mountPoint, "work");
    fs.mkdirSync(work, { mode: 0o700 });
    fs.chownSync(work, owner.uid, owner.gid);
    return work;
  }

  async destroy(): Promise<void> {
    if (this.mounted) await this.exec("umount", ["-l", this.mountPoint]);
    this.mounted = false;
    fs.rmSync(this.image, { force: true });
  }
}
