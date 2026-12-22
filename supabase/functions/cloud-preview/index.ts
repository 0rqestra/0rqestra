// Supabase Edge Function: POST …/cloud-preview { run, token } with the person's sign-in → { url } that opens the
// preview as that person (core.ts): for the run's owner, and for every member of the shared project the run belongs to. Not deployed until Philip says so; then, typed in a terminal (never in git):
//   supabase secrets set ORQ_PREVIEW_DOMAIN=orqestra-sites.se ORQ_PREVIEW_SECRET=<the worker's ORQ_PREVIEW_SECRET>
//   supabase functions deploy cloud-preview
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { previewConfig, previewLink } from "./core.ts";

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };

const PROJECT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(404, { error: "not_found" });
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anon) return json(503, { error: "previews_not_configured" });
  const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return json(401, { error: "not_signed_in" });
  // The person's own client: the run is read under row-level security, so only the owner finds it.
  const client = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: who, error } = await client.auth.getUser(token);
  if (error || !who.user) return json(401, { error: "not_signed_in" });
  let input: unknown;
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "invalid_request" });
  }
  const runId = (input as { run?: unknown } | null)?.run;
  const validRun = typeof runId === "string" && /^[0-9a-f-]{36}$/.test(runId);
  // The owner reads the run under row-level security. Anyone else is let in only as a member of the run's project, which
  // the service key checks here (it reads only this run's owner, project and previews, and the membership). Never in git.
  let row: { user_id?: unknown; result?: unknown } | null = validRun
    ? (await client.from("cloud_runs").select("user_id,result").eq("id", runId).maybeSingle()).data
    : null;
  let member = false;
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!row && validRun && service) {
    const admin = createClient(url, service, { auth: { persistSession: false } });
    const run = (await admin.from("cloud_runs").select("user_id,project_id,result").eq("id", runId).maybeSingle()).data;
    const project = typeof run?.project_id === "string" && PROJECT.test(run.project_id)
      ? (await admin.from("shared_projects").select("team_id").eq("id", run.project_id).maybeSingle()).data
      : null;
    if (run && project) {
      const found = (await admin.from("team_members").select("user_id").eq("team_id", project.team_id).eq("user_id", who.user.id).maybeSingle()).data;
      if (found) {
        row = { user_id: run.user_id, result: run.result };
        member = true;
      }
    }
  }
  const answer = await previewLink(previewConfig((n) => Deno.env.get(n)), input, who.user.id, row, Date.now(), member);
  return json(answer.status, answer.body);
});
