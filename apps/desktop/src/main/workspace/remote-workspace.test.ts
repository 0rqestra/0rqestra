import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ManagedWorkspaceClient, type ManagedCalls } from "./managed-workspace";
import { RemoteWorkspaceClient } from "./remote-workspace";

const PROJECT = "11111111-1111-4111-8111-111111111111";
let server: http.Server | null = null;
afterEach(() => { server?.closeAllConnections(); server?.close(); server = null; });

describe("a workspace server whose connection breaks in the middle of an answer", () => {
  // cut: how many of the first answers stop halfway.
  async function client(cut: number) {
    let n = 0;
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Length": "10" });
      if (n++ < cut) res.write("01234", () => res.destroy());
      else res.end("0123456789");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return new RemoteWorkspaceClient(PROJECT, async () => ({ ticket: "t", endpoint }), { sleep: async () => undefined, attempts: 3 });
  }

  it("reads the file again", async () => {
    expect((await (await client(1)).getVersion("a.bin", "")).data.toString()).toBe("0123456789");
  });

  it("says that the server cannot be reached when it keeps breaking", async () => {
    await expect((await client(99)).getVersion("a.bin", "")).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("a managed workspace with more files than one answer of the Data API holds", () => {
  // The Data API as PostgREST answers: at most maxRows rows, whatever was asked for, without a word about the rest.
  function managed(count: number, maxRows: number) {
    const paths = Array.from({ length: count }, (_, i) => `src/${String(i).padStart(5, "0")} & file.ts`);
    let selects = 0;
    const calls = {
      rpc: async () => ({ files: count }),
      select: async (_table: string, query: string) => {
        selects++;
        const q = new URLSearchParams(query);
        const after = /^gt\.(.*)$/.exec(q.get("path") ?? "")?.[1];
        return paths.filter((p) => after === undefined || p > after).slice(0, Math.min(maxRows, Number(q.get("limit") ?? Infinity))).map((p) => ({ path: p, sha256: crypto.createHash("sha256").update(p).digest("hex"), size: 1, updated_at: "", updated_by: null }));
      },
    } as unknown as ManagedCalls;
    return { client: new ManagedWorkspaceClient(PROJECT, calls), paths, selects: () => selects };
  }

  it("lists every file: a file left out would be taken for removed, and deleted here", async () => {
    for (const maxRows of [1000, 300]) {
      const m = managed(2500, maxRows);
      expect((await m.client.list()).map((f) => f.path)).toEqual(m.paths);
    }
  });

  it("asks once for a project that fits in one answer", async () => {
    const m = managed(3, 1000);
    expect(await m.client.list()).toHaveLength(3);
    expect(m.selects()).toBe(1);
  });
});
