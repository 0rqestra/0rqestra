// Where a deploy gets the project's files: the person's own project in the cloud bucket, read the way the worker is allowed to read
// it (a deploy it holds, for that owner and project only: supabase/migrations/20261221120000_hosting_files.sql). Read-only. Nothing
// is written back, and dependencies and the repository's history are never copied.

import { copyListed } from "../production";
import { StorageCopyError } from "../project-files";
import { HostingError } from "./controller";
import { PROJECT_ID } from "./host-box";
import type { HostingSource } from "./service";

export interface StorageLike {
  list(prefix: string): Promise<string[]>;
  get(key: string): Promise<Buffer | null>;
}

const OWNER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_COPIED = new Set(["node_modules", ".git"]);
// Files that hold passwords or keys, by name. No deploy carries one, wherever its files come from; example env files go along.
const SECRET = [/^\.env$/, /^\.env\.(?!(example|sample|template|dist)$).+$/, /\.(pem|key|p12|pfx|ppk|jks|keystore|tfstate)$/, /^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)/, /^(\.npmrc|\.netrc|\.git-credentials|credentials\.json)$/];
export const isSecretName = (name: string): boolean => SECRET.some((r) => r.test(name));

export class StorageHostingSource implements HostingSource {
  constructor(private readonly store: StorageLike, private readonly o: { maxBytes?: number; maxFiles?: number; maxFileBytes?: number } = {}) {}

  async pull(owner: string, project: string, into: string): Promise<void> {
    if (!OWNER.test(owner) || !PROJECT_ID.test(project)) throw new HostingError("This project cannot be hosted.");
    const maxBytes = this.o.maxBytes ?? 500 * 1024 * 1024;
    const maxFiles = this.o.maxFiles ?? 10_000;
    const maxFileBytes = this.o.maxFileBytes ?? 100 * 1024 * 1024;
    let files = 0;
    try {
      await copyListed(this.store, `${owner}/${project}`, into, {
        wanted: (rel) => !rel.split("/").some((part) => NOT_COPIED.has(part)) && !isSecretName(rel.slice(rel.lastIndexOf("/") + 1)),
        listed: (count) => {
          files = count;
          if (count > maxFiles) throw new HostingError(`The project has more than ${maxFiles} files, which is too many to host.`);
        },
        check: (rel, body, total) => {
          if (body.length > maxFileBytes) throw new HostingError(`${rel} is larger than ${Math.round(maxFileBytes / 1024 / 1024)} MB.`);
          if (total > maxBytes) throw new HostingError(`The project is larger than ${Math.round(maxBytes / 1024 / 1024)} MB, which is too much to host.`);
        },
      });
    } catch (e) {
      throw e instanceof StorageCopyError ? new HostingError(e.message) : e;
    }
    if (files === 0) throw new HostingError("This project is saved on your computer only. Choose Add a teammate in its ⋯ menu, then Keep files in Orqestra Cloud under Computer access, and deploy again.");
  }
}
