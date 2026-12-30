import crypto from "node:crypto";
import { PREVIEW_CSP, PREVIEW_HEADERS } from "./products";
import { withPicker } from "./picker";

// A running app (main/sandbox) is shown through the preview scheme, so the frame keeps its own origin,
// and the same isolation as a plain page. Requests are passed to the app's port on this computer's
// loopback address, and nowhere else.

export function appHost(projectId: string, productId: string): string {
  return `a${crypto.createHash("sha256").update(`${projectId}\n${productId}`).digest("hex").slice(0, 31)}`;
}

const DROP = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive", "content-security-policy", "content-security-policy-report-only", "x-frame-options", "strict-transport-security", "alt-svc"]);
const MAX_HTML = 3_000_000;

// WebSockets cannot pass through a custom scheme, so the page opens them straight to its app's port. The CSP
// is what confines it: that one loopback address is added to connect-src, for this app's responses only.
export function appCsp(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return PREVIEW_CSP;
  return PREVIEW_CSP.replace("connect-src 'self'", `connect-src 'self' ws://127.0.0.1:${port}`);
}

// A page often builds its URLs for http: "http://" + location.host + "/api". The preview is not on http, so
// this sends requests (fetch, XMLHttpRequest, EventSource) for its own host back to its own origin, and its
// sockets (ws://<location.host>/..., or "/path") to the address above. Any other address is left alone. It is a
// convenience, not a guard: a page that skips it still meets the CSP above.
export function socketScript(port: number): string {
  return `(() => {
  const own = (url, schemes, base) => {
    try {
      const to = new URL(url, document.baseURI);
      return to.hostname === location.hostname && schemes.includes(to.protocol) ? base + to.pathname + to.search : url;
    } catch { return url; }
  };
  const web = (url) => own(String(url), ['http:', 'https:'], location.protocol + '//' + location.host);
  const Socket = window.WebSocket;
  if (Socket) window.WebSocket = class WebSocket extends Socket {
    constructor(url, protocols) { super(own(String(url), ['ws:', 'wss:', 'http:', 'https:', 'orqestra-preview:'], 'ws://127.0.0.1:${port}'), protocols); }
  };
  const fetch = window.fetch;
  if (fetch) window.fetch = (input, init) => fetch.call(window, typeof input === 'string' || input instanceof URL ? web(input) : input, init);
  const xhr = window.XMLHttpRequest?.prototype;
  if (xhr) {
    const open = xhr.open;
    xhr.open = function (method, url, ...rest) { return open.call(this, method, web(url), ...rest); };
  }
  const Events = window.EventSource;
  if (Events) window.EventSource = class EventSource extends Events {
    constructor(url, init) { super(web(url), init); }
  };
})();`;
}

// Before any of the page's own scripts: first in <head>, else right after <html> or the doctype.
export function withSocket(html: string, port: number): string {
  const found = /<head(\s[^>]*)?>/i.exec(html) ?? /<html(\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
  const at = found ? found.index + found[0].length : 0;
  return `${html.slice(0, at)}<script>${socketScript(port)}</script>${html.slice(at)}`;
}

// The app's own headers, without those that do not apply through the proxy, plus the preview's.
export function proxiedHeaders(source: Headers, port: number): Headers {
  const out = new Headers();
  source.forEach((value, name) => {
    if (DROP.has(name.toLowerCase())) return;
    if (name.toLowerCase() === "location") {
      // An absolute redirect to the app itself stays inside the preview.
      const prefix = `http://127.0.0.1:${port}`;
      const local = [prefix, `http://localhost:${port}`, "http://0.0.0.0:3000", "http://localhost:3000"].find((p) => value.startsWith(p));
      out.set(name, local ? value.slice(local.length) || "/" : value);
      return;
    }
    out.append(name, value);
  });
  for (const [name, value] of Object.entries(PREVIEW_HEADERS)) out.set(name, value);
  out.set("Content-Security-Policy", appCsp(port));
  return out;
}

export async function proxyToApp(request: Request, port: number, fetcher: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  const target = `http://127.0.0.1:${port}${url.pathname}${url.search}`;
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("origin");
  headers.delete("referer");
  let response: Response;
  try {
    const init: RequestInit = { method: request.method, headers, redirect: "manual" };
    if (!["GET", "HEAD"].includes(request.method)) init.body = await request.arrayBuffer();
    response = await fetcher(target, init);
  } catch {
    return new Response("The app does not answer. It may have stopped; start it again from the preview.", { status: 502, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
  }
  const out = proxiedHeaders(response.headers, port);
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/html") && request.method === "GET") {
    const text = await response.text();
    return new Response(text.length <= MAX_HTML ? withSocket(withPicker(text), port) : text, { status: response.status, headers: out });
  }
  return new Response([204, 304].includes(response.status) || request.method === "HEAD" ? null : response.body, { status: response.status, headers: out });
}
