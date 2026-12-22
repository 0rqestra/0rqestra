// Supabase Edge Function: POST …/hosting-open { owner, project } with the person's sign-in → { url } that opens the hosted project as
// that person (core.ts). Not deployed until Philip says so; then, typed in a terminal (never in git):
//   supabase secrets set ORQ_HOSTING_SECRET=<the worker's ORQ_HOSTING_SECRET> ORQ_HOSTING_DOMAIN=orqestra-sites.se
//   supabase functions deploy hosting-open
// The service key (which Supabase gives every function) is used for one thing: hosting_check, which only answers yes or no.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { openConfig, openLink } from "./core.ts";

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(404, { error: "not_found" });
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return json(503, { error: "hosting_not_configured" });
  const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return json(401, { error: "not_signed_in" });
  const client = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: who, error } = await client.auth.getUser(token);
  if (error || !who.user) return json(401, { error: "not_signed_in" });
  let input: unknown;
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "invalid_request" });
  }
  const admin = createClient(url, service, { auth: { persistSession: false } });
  const answer = await openLink(openConfig((n) => Deno.env.get(n)), input, who.user.id, async (q) => {
    const r = await admin.rpc("hosting_check", { p_owner: q.owner, p_project: q.project, p_user: q.user, p_token_hash: null });
    return r.error ? null : (r.data as { allow?: unknown } | null);
  });
  return json(answer.status, answer.body);
});
