// Where a deploy gets the project's files: the person's own project in the cloud bucket, read the way the worker is allowed to read
// it (a deploy it holds, for that owner and project only: supabase/migrations/20261221120000_hosting_files.sql). Read-only. Nothing
// is written back, and dependencies and the repository's history are never copied.

import { safeRel, writeInside } from "../production";
import { HostingError } from "./controller";
import { PROJECT_ID } from "./host-box";
import type { HostingSource } from "./service";

export interface StorageLike {
  list(prefix: string): Promise<string[]>;
  get(key: string): Promise<Buffer | null>;
}

const OWNER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_COPIED = new Set(["node_modules", ".git"]);

export class StorageHostingSource implements HostingSource {
  constructor(private readonly store: StorageLike, private readonly o: { maxBytes?: number; maxFiles?: number; maxFileBytes?: number } = {}) {}

  async pull(owner: string, project: string, into: string): Promise<void> {
    if (!OWNER.test(owner) || !PROJECT_ID.test(project)) throw new HostingError("This project cannot be hosted.");
    const maxBytes = this.o.maxBytes ?? 500 * 1024 * 1024;
    const maxFiles = this.o.maxFiles ?? 10_000;
    const maxFileBytes = this.o.maxFileBytes ?? 100 * 1024 * 1024;
    const prefix = `${owner}/${project}`;
    let bytes = 0;
    let files = 0;
    for (const key of await this.store.list(prefix)) {
      // Only what is really under the project's own folder, written only inside the folder it is copied to.
      if (!key.startsWith(`${prefix}/`)) continue;
      const rel = key.slice(prefix.length + 1);
      if (!safeRel(rel) || rel.split("/").some((part) => NOT_COPIED.has(part))) continue;
      if (++files > maxFiles) throw new HostingError(`The project has more than ${maxFiles} files, which is too many to host.`);
      const body = await this.store.get(key);
      if (!body) continue;
      if (body.length > maxFileBytes) throw new HostingError(`${rel} is larger than ${Math.round(maxFileBytes / 1024 / 1024)} MB.`);
      bytes += body.length;
      if (bytes > maxBytes) throw new HostingError(`The project is larger than ${Math.round(maxBytes / 1024 / 1024)} MB, which is too much to host.`);
      writeInside(into, rel, body);
    }
    if (files === 0) throw new HostingError("This project is saved on your computer only. Choose Add a teammate in its ⋯ menu, then Keep files in Orqestra Cloud under Computer access, and deploy again.");
  }
}
