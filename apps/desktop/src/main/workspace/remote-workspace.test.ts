import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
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
