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

  // Two shapes of app, both written as if the page were on http: one talks over sockets, one over requests.
  const page = (over: Record<string, unknown> = {}) => {
    const location = { hostname: "aapp", host: "aapp", protocol: "orqestra-preview:", origin: "orqestra-preview://aapp" };
    const window: Record<string, unknown> = { ...over };
    const context = { window, URL, String, location, document: { baseURI: "orqestra-preview://aapp/game/index.html" } };
    vm.runInNewContext(socketScript(41234), context);
    return { window, context };
  };

  it("takes a realtime app's socket address, however it builds it from location", () => {
    const opened: string[] = [];
    const { window, context } = page({ WebSocket: class { constructor(url: string) { opened.push(url); } } });
    for (const built of ["(location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/play'", "location.origin.replace(/^http/, 'ws') + '/play'", "'http://' + location.host + '/play'", "'/play'"]) {
      vm.runInNewContext(`new window.WebSocket(${built})`, context);
    }
    expect(opened).toEqual(Array(4).fill("ws://127.0.0.1:41234/play"));
    expect(window.fetch).toBeUndefined();
  });

  it("brings a request app's http addresses for its own host back to its own origin, and no other", () => {
    const asked: unknown[] = [];
    class Xhr { open(_method: string, url: string) { asked.push(url); } }
    class Events { constructor(url: string) { asked.push(url); } }
    const { window } = page({ fetch: (input: unknown) => void asked.push(input), XMLHttpRequest: Xhr, EventSource: Events });
    const get = window.fetch as (input: unknown) => void;
    const Source = window.EventSource as typeof Events;
    get("http://aapp/api/items?x=1");
    get(new URL("https://aapp:3000/api/items"));
    new Xhr().open("POST", "http://aapp/api/save");
    new Source("https://aapp/events");
    expect(asked.splice(0)).toEqual(["orqestra-preview://aapp/api/items?x=1", "orqestra-preview://aapp/api/items", "orqestra-preview://aapp/api/save", "orqestra-preview://aapp/events"]);
    const request = new Request("http://aapp/kept-as-is");
    const untouched = ["/api/items", "api/items", "http://127.0.0.1:41234/api", "https://example.com/", "data:text/plain,x", request];
    for (const url of untouched) get(url);
    expect(asked).toEqual(untouched);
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
