import { describe, expect, it } from "vitest";
import { localRedirect, proxiedHeaders, proxyToApp } from "./app-proxy.js";
import { NO_WEBRTC, PREVIEW_CSP, PREVIEW_HEADERS, withoutWebRtc } from "./products.js";

describe("a running app's answers", () => {
  it("cannot widen the preview's rules, or ask the browser to connect elsewhere", () => {
    const h = proxiedHeaders(new Headers({ "content-security-policy": "connect-src *", "content-security-policy-report-only": "connect-src *", "connection-allowlist": "(\"*\");webrtc=allow", link: "<https://x.example>; rel=preconnect", refresh: "0; url=https://x.example", "service-worker-allowed": "/", "clear-site-data": "*" }), 41234);
    expect(h.get("content-security-policy")).toBe(PREVIEW_CSP);
    expect(h.get("connection-allowlist")).toBe("(response-origin);redirects=allow;webrtc=block");
    for (const name of ["content-security-policy-report-only", "link", "refresh", "service-worker-allowed", "clear-site-data"]) expect(h.get(name), name).toBeNull();
    expect(PREVIEW_HEADERS["Content-Security-Policy"]).not.toMatch(/wss?:|http:|localhost|127\./);
  });

  it("keeps a redirect inside the preview, or drops it", () => {
    expect(localRedirect("/login?next=%2F", 4000)).toBe("/login?next=%2F");
    expect(localRedirect("next", 4000, "/a/b")).toBe("/a/next");
    expect(localRedirect("http://127.0.0.1:4000/x#y", 4000)).toBe("/x#y");
    expect(localRedirect("http://localhost:3000/x", 4000)).toBe("/x");
    expect(localRedirect("http://127.0.0.1:4000//evil.example/a", 4000)).toBe("/evil.example/a");
    for (const out of ["https://evil.example/", "//evil.example/", "\\\\evil.example\\", "http://127.0.0.1:40001/", "http://127.0.0.1:4000.evil.example/", "http://127.0.0.1:4000@evil.example/", "http://localhost:4001/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "http://["]) expect(localRedirect(out, 4000), out).toBeNull();
    expect(proxiedHeaders(new Headers({ location: "https://evil.example/" }), 4000).get("location")).toBeNull();
  });

  it("takes WebRTC away before the page's own scripts, in app pages only", async () => {
    for (const [html, before] of [
      ['<!doctype html><html><head lang="en"><script src="a.js"></script></head></html>', '<head lang="en">'],
      ["<!DOCTYPE html><header></header><script></script>", "<!DOCTYPE html>"],
      ["<script src=a.js></script>", ""],
    ] as const) expect(withoutWebRtc(html).indexOf("<script>")).toBe(before ? html.indexOf(before) + before.length : 0);
    const serve = (type: string) => proxyToApp(new Request("http://aapp/"), 41234, (async () => new Response("<head></head>", { headers: { "content-type": type } })) as unknown as typeof fetch);
    expect(await (await serve("text/html")).text()).toContain(NO_WEBRTC);
    expect(await (await serve("text/plain")).text()).toBe("<head></head>");
  });
});
