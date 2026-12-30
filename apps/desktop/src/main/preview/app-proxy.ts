import crypto from "node:crypto";
import { PREVIEW_HEADERS, withoutWebRtc } from "./products";
import { withPicker } from "./picker";

// A running app (main/sandbox) is shown through the preview's server, so the frame keeps its own origin,
// and the same isolation as a plain page. Requests are passed to the app's port on this computer's
// loopback address, and nowhere else.

export function appHost(projectId: string, productId: string): string {
  return `a${crypto.createHash("sha256").update(`${projectId}\n${productId}`).digest("hex").slice(0, 31)}`;
}

// Headers that do not apply through the proxy, or that would reach past the preview's rules.
const DROP = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive", "content-security-policy", "content-security-policy-report-only", "x-frame-options", "strict-transport-security", "alt-svc",
  "connection-allowlist", "connection-allowlist-report-only", "link", "refresh", "clear-site-data", "service-worker-allowed", "reporting-endpoints", "report-to", "nel"]);
const MAX_HTML = 3_000_000;

// A redirect stays inside the preview: a path of the app's own, or nothing.
export function localRedirect(value: string, port: number, from = "/"): string | null {
  const app = `http://127.0.0.1:${port}`;
  if (!URL.canParse(value, app + from)) return null;
  const to = new URL(value, app + from);
  if (to.protocol !== "http:" || ![`127.0.0.1:${port}`, `localhost:${port}`, "0.0.0.0:3000", "localhost:3000"].includes(to.host)) return null;
  // "//elsewhere" would be read as another host.
  return `${to.pathname.replace(/^\/{2,}/, "/")}${to.search}${to.hash}`;
}

// The app's own headers, without those that do not apply through the proxy, plus the preview's.
export function proxiedHeaders(source: Headers, port: number, from = "/"): Headers {
  const out = new Headers();
  source.forEach((value, name) => {
    if (DROP.has(name.toLowerCase())) return;
    if (name.toLowerCase() === "location") {
      const local = localRedirect(value, port, from);
      if (local !== null) out.set(name, local);
      return;
    }
    out.append(name, value);
  });
  for (const [name, value] of Object.entries(PREVIEW_HEADERS)) out.set(name, value);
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
    const init: RequestInit = { method: request.method, headers, redirect: "manual", signal: request.signal };
    if (!["GET", "HEAD"].includes(request.method)) init.body = await request.arrayBuffer();
    response = await fetcher(target, init);
  } catch {
    return new Response("The app does not answer. It may have stopped; start it again from the preview.", { status: 502, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
  }
  const out = proxiedHeaders(response.headers, port, url.pathname);
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/html") && request.method === "GET") {
    const text = await response.text();
    return new Response(text.length <= MAX_HTML ? withoutWebRtc(withPicker(text)) : text, { status: response.status, headers: out });
  }
  return new Response([204, 304].includes(response.status) || request.method === "HEAD" ? null : response.body, { status: response.status, headers: out });
}
