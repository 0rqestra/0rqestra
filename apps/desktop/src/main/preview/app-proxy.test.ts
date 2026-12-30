import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { appCsp, proxiedHeaders, proxyToApp, socketScript, withSocket } from "./app-proxy.js";
import { PREVIEW_CSP, PREVIEW_HEADERS } from "./products.js";

const connectSrc = (csp: string) => csp.split("; ").find((d) => d.startsWith("connect-src "));

describe("a running app's WebSockets", () => {
  it("may reach its own port on loopback and nothing more", () => {
    expect(connectSrc(appCsp(41234))).toBe("connect-src 'self' ws://127.0.0.1:41234 data: blob:");
    // Every other rule is the preview's own.
    expect(appCsp(41234).replace(" ws://127.0.0.1:41234", "")).toBe(PREVIEW_CSP);
  });

  it("opens nothing for plain pages or a port that is no port", () => {
    expect(PREVIEW_HEADERS["Content-Security-Policy"]).not.toMatch(/wss?:/);
    for (const port of [0, -1, 1.5, 70000, Number.NaN]) expect(appCsp(port)).toBe(PREVIEW_CSP);
  });

  it("cannot be widened by the app's own headers", () => {
    const h = proxiedHeaders(new Headers({ "content-security-policy": "connect-src *", "content-security-policy-report-only": "connect-src *" }), 41234);
    expect(h.get("content-security-policy")).toBe(appCsp(41234));
    expect(h.get("content-security-policy-report-only")).toBeNull();
  });

  it("sends sockets to the page's own host to the app, and leaves every other address for the CSP to refuse", () => {
    const opened: string[] = [];
    class Native { static OPEN = 1; constructor(url: string) { opened.push(url); } }
    const window = { WebSocket: Native as unknown };
    vm.runInNewContext(socketScript(41234), { window, URL, String, location: { hostname: "aapp" }, document: { baseURI: "orqestra-preview://aapp/game/index.html" } });
    const Socket = window.WebSocket as typeof Native;
    for (const url of ["ws://aapp", "wss://aapp/live?room=1", "ws://aapp:3000/ws", "/ws"]) new Socket(url);
    expect(opened.splice(0)).toEqual(["ws://127.0.0.1:41234/", "ws://127.0.0.1:41234/live?room=1", "ws://127.0.0.1:41234/ws", "ws://127.0.0.1:41234/ws"]);
    const elsewhere = ["ws://127.0.0.1:3000/", "ws://localhost:41234/", "wss://example.com/", "ws://aapp.example.com/", "ws://bapp/", "ws://[bad"];
    for (const url of elsewhere) new Socket(url);
    expect(opened).toEqual(elsewhere);
    expect(Socket.OPEN).toBe(1);
  });

  it("adds the script before the app's own scripts, to app pages only", async () => {
    for (const [html, before] of [
      ['<!doctype html><html><head lang="en"><script src="a.js"></script></head></html>', '<head lang="en">'],
      ["<!DOCTYPE html><header></header><script></script>", "<!DOCTYPE html>"],
      ["<script src=a.js></script>", ""],
    ] as const) expect(withSocket(html, 5).indexOf("<script>")).toBe(before ? html.indexOf(before) + before.length : 0);
    const serve = (type: string) => proxyToApp(new Request("orqestra-preview://aapp/"), 41234, (async () => new Response("<head></head>", { headers: { "content-type": type } })) as unknown as typeof fetch);
    expect(await (await serve("text/html")).text()).toContain("ws://127.0.0.1:41234");
    expect(await (await serve("text/plain")).text()).toBe("<head></head>");
  });
});
