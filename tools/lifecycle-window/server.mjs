// The tests' stand-in for Supabase (fake-supabase.fixture.ts) on a local port, so two real app windows can share one account server.
// Not a real Supabase: its rules are a copy of the database's, whose own tests are apps/cloud/src/project-{deletion,leave}.pg.test.ts.
//   node server.mjs <port>      POST /test {"js": "..."} runs a line against the stand-in (only from this computer)
import http from "node:http";
import path from "node:path";
import { createServer } from "vite";

const root = path.resolve(import.meta.dirname, "../..");
const vite = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, watch: null }, appType: "custom", optimizeDeps: { noDiscovery: true } });
const { FakeSupabase } = await vite.ssrLoadModule("/apps/desktop/src/main/teams/fake-supabase.fixture.ts");
const server = new FakeSupabase();

// Hosting, as far as the row in the window needs it: one shared app node and a made-up worker that builds for two seconds. No server runs anything here.
const host = { artifacts: [], status: null, requests: [], logs: [], secrets: new Map(), builds: 0 };
server.host = host;
function hosting(url, method, body, headers) {
  const u = new URL(url, "http://x");
  const what = u.pathname.replace("/rest/v1/", "").replace("rpc/", "");
  const me = server.tokens.get((headers.authorization ?? "").replace(/^Bearer /, ""))?.userId;
  const role = (project) => { const p = server.projects.find((x) => String(project).startsWith(x.id)); return p ? server.members.find((m) => m.team_id === p.team_id && m.user_id === me)?.role ?? null : null; };
  const eq = (k) => (u.searchParams.get(k) ?? "").replace(/^eq\./, "");
  const no = (message) => [403, { code: "42501", message }];
  const set = (status) => { host.status = { ...host.status, project_id: host.project, owner_id: host.owner, status, url: status.state === "running" ? "https://padel-1234.example.test/" : null, updated_at: new Date().toISOString() }; };
  if (method === "GET") switch (what) {
    case "project_artifacts": return [200, role(eq("shared_project_id")) ? host.artifacts : []];
    case "hosting_status": return [200, host.status && role(eq("project_id")) ? [host.status] : []];
    case "hosting_requests": return [200, host.requests.filter((r) => r.owner_id === me).slice(-1)];
    case "hosted_projects": return [200, host.status && role(eq("project_id")) ? [{ owner_id: host.owner, access: "shared" }] : []];
    case "hosting_logs": return [200, ["owner", "member"].includes(role(eq("project_id"))) ? host.logs.filter((l) => l.kind === eq("kind")).toReversed() : []];
    default: return null;
  }
  const editor = ["owner", "member"].includes(role(body.p_project));
  switch (what) {
    case "artifact_set_hosting": host.artifacts[0].hosting_project = body.p_hosting; host.artifacts[0].hosting_owner = host.owner; return [200, host.artifacts[0]];
    case "hosting_request_shared": {
      if (!editor) return no("hosting_not_a_member");
      host.project = body.p_project; host.owner ??= me;
      const r = { owner_id: me, action: body.p_action, status: "running", message: null };
      host.requests.push(r);
      const versions = host.status?.status.versions ?? [];
      if (body.p_action === "stop") { set({ state: "stopped", version: versions.at(-1), versions }); r.status = "done"; return [200, crypto.randomUUID()]; }
      if (body.p_action !== "deploy") { set({ state: "running", version: versions.at(-1), versions }); r.status = "done"; return [200, crypto.randomUUID()]; }
      const n = ++host.builds;
      set({ state: "building", version: null, versions });
      setTimeout(() => {
        const ok = !host.failNext; host.failNext = false;
        host.logs.push({ kind: "build", attempt: n, ok, lines: ["$ npm ci", "$ npm run build", ok ? `built version ${n}` : "the build is broken on purpose"], updated_at: new Date().toISOString() });
        if (ok) { host.logs = host.logs.filter((l) => l.kind !== "runtime"); host.logs.push({ kind: "runtime", attempt: 0, ok: null, lines: ["listening on 3000", `version ${n}`], updated_at: new Date().toISOString() }); }
        const next = ok ? [...versions, n] : versions;
        set({ state: next.length ? "running" : "failed", version: next.at(-1) ?? null, versions: next, lastError: ok ? null : "npm run build failed (exit 1)." });
        r.status = ok ? "done" : "failed";
      }, 2500);
      return [200, crypto.randomUUID()];
    }
    case "hosting_secrets_list": return editor ? [200, [...host.secrets.keys()].map((name) => ({ name, version: 1 }))] : no("hosting_not_a_member");
    case "hosting_secret_set": if (!editor) return no("hosting_not_a_member"); host.secrets.set(body.p_name, body.p_value); return [200, { version: 1 }];
    case "hosting_secret_delete": return editor ? [200, host.secrets.delete(body.p_name)] : no("hosting_not_a_member");
    default: return null;
  }
}
http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  if (req.url === "/test") {
    try { res.end(JSON.stringify(new Function("s", `return ${JSON.parse(body.toString()).js}`)(server) ?? null)); } catch (e) { res.statusCode = 500; res.end(String(e)); }
    return;
  }
  const text = /json|text/.test(req.headers["content-type"] ?? "");
  const headers = { ...req.headers, Authorization: req.headers.authorization ?? "" };
  try {
    const h = hosting(req.url, req.method, text && body.length ? JSON.parse(body.toString()) : {}, req.headers);
    if (h) { res.writeHead(h[0], { "content-type": "application/json" }); res.end(JSON.stringify(h[1])); return; }
    const r = await server.fetch(`http://127.0.0.1${req.url}`, { method: req.method, headers, body: body.length ? (text ? body.toString() : new Uint8Array(body)) : undefined });
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(r.status === 204 ? undefined : Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: String(e) }));
  }
}).listen(Number(process.argv[2]), "127.0.0.1", () => console.log("ready"));
