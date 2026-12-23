import crypto from "node:crypto";
import http from "node:http";

// A stand-in for the parts of Supabase the Live Event Server calls, served over real HTTP: Auth's
// GET /auth/v1/user, and the Data API's shared_projects and team_members with the same row-level
// security as the real tables (a user sees a project, and its team's members, only as a member).
// Error bodies follow what Supabase returns (Auth: error_code/msg, PostgREST: code/message).

type Role = "owner" | "member" | "viewer";

export interface FakeSupabase {
  url: string;
  // Issues a JWT-shaped token for a user that expires in `ttlSeconds` (negative: already expired).
  token(userId: string, ttlSeconds?: number): string;
  // Ends a session (sign-out): Auth refuses the token from now on.
  signOut(token: string): void;
  addProject(projectId: string, teamId: string): void;
  setMember(teamId: string, userId: string, role: Role): void;
  removeMember(teamId: string, userId: string): void;
  // Issues a hosting worker's token, as Dev's sign-in hook does (role hosting_worker, and the worker's id), and takes a worker's registration back.
  workerToken(workerId: string, ttlSeconds?: number): string;
  revokeWorker(workerId: string): void;
  setDown(down: boolean): void;
  requests: { path: string }[];
  close(): Promise<void>;
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

export async function startFakeSupabase(publishableKey = "sb_publishable_test"): Promise<FakeSupabase> {
  const sessions = new Map<string, { userId: string; exp: number; signedOut: boolean; worker?: string }>();
  const revokedWorkers = new Set<string>();
  const projects = new Map<string, string>(); // project -> team
  const members = new Map<string, Map<string, Role>>(); // team -> user -> role
  const requests: { path: string }[] = [];
  let down = false;

  const isMember = (teamId: string, userId: string) => members.get(teamId)?.has(userId) === true;
  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const bodyOf = async (req: http.IncomingMessage) => {
    let text = "";
    for await (const part of req) text += String(part);
    return JSON.parse(text || "{}") as Record<string, unknown>;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    requests.push({ path: url.pathname });
    if (down) return json(res, 503, { message: "unavailable" });
    if (req.headers.apikey !== publishableKey) return json(res, 401, { message: "Invalid API key" });
    const auth = String(req.headers.authorization ?? "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const session = sessions.get(token);
    const expired = session ? session.exp * 1000 <= Date.now() : false;

    if (url.pathname === "/auth/v1/user") {
      if (!session) return json(res, 403, { code: 403, error_code: "bad_jwt", msg: "invalid JWT: unable to parse or verify signature" });
      if (expired) return json(res, 403, { code: 403, error_code: "bad_jwt", msg: "invalid JWT: token has invalid claims: token is expired" });
      if (session.signedOut) return json(res, 403, { code: 403, error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" });
      return json(res, 200, { id: session.userId, aud: "authenticated", role: "authenticated" });
    }
    if (url.pathname.startsWith("/rest/v1/")) {
      if (!session) return json(res, 401, { code: "PGRST301", message: "No suitable key or wrong key type" });
      if (expired) return json(res, 401, { code: "PGRST301", message: "JWT expired" });
      const eq = (name: string) => (url.searchParams.get(name) ?? "").replace(/^eq\./, "");
      const uid = session.userId;
      if (url.pathname === "/rest/v1/shared_projects") {
        const teamId = projects.get(eq("id"));
        return json(res, 200, teamId && isMember(teamId, uid) ? [{ team_id: teamId }] : []);
      }
      if (url.pathname === "/rest/v1/team_members") {
        const teamId = eq("team_id");
        const role = members.get(teamId)?.get(eq("user_id"));
        return json(res, 200, isMember(teamId, uid) && role ? [{ role }] : []);
      }
      // hosting_workspace_ticket for a deploy that does not exist: the worker check first (as private.cloud_worker_check), then "no such request".
      if (req.method === "POST" && url.pathname === "/rest/v1/rpc/hosting_workspace_ticket") {
        const asked = (await bodyOf(req)).p_worker;
        if (!session.worker) return json(res, 403, { code: "42501", message: "permission denied for function hosting_workspace_ticket" });
        if (revokedWorkers.has(session.worker) || asked !== session.worker) return json(res, 403, { code: "42501", message: "worker_not_allowed" });
        return json(res, 400, { code: "P0001", message: "hosting_no_such_request" });
      }
    }
    return json(res, 404, { message: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  const issue = (userId: string, ttlSeconds: number, claims: Record<string, string>, worker?: string) => {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ iss: `http://127.0.0.1:${port}/auth/v1`, sub: userId, exp, ...claims, n: crypto.randomUUID() })}.${crypto.randomBytes(16).toString("base64url")}`;
    sessions.set(token, { userId, exp, signedOut: false, ...(worker ? { worker } : {}) });
    return token;
  };

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    token: (userId, ttlSeconds = 3600) => issue(userId, ttlSeconds, { role: "authenticated" }),
    workerToken: (workerId, ttlSeconds = 3600) => issue("f0000000-0000-4000-8000-000000000001", ttlSeconds, { role: "hosting_worker", worker_id: workerId }, workerId),
    revokeWorker(workerId) {
      revokedWorkers.add(workerId);
    },
    signOut(token) {
      const s = sessions.get(token);
      if (s) s.signedOut = true;
    },
    addProject(projectId, teamId) {
      projects.set(projectId, teamId);
    },
    setMember(teamId, userId, role) {
      if (!members.has(teamId)) members.set(teamId, new Map());
      members.get(teamId)!.set(userId, role);
    },
    removeMember(teamId, userId) {
      members.get(teamId)?.delete(userId);
    },
    setDown(value) {
      down = value;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
