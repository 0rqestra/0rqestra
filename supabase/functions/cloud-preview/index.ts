// Supabase Edge Function: POST …/cloud-preview { run, token } with the person's sign-in → { url } that opens the
// preview as its owner (core.ts). Not deployed until Philip says so; then, typed in a terminal (never in git):
//   supabase secrets set ORQ_PREVIEW_DOMAIN=orqestra-sites.se ORQ_PREVIEW_SECRET=<the worker's ORQ_PREVIEW_SECRET>
//   supabase functions deploy cloud-preview
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { previewConfig, previewLink } from "./core.ts";

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };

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
  const row = typeof runId === "string" && /^[0-9a-f-]{36}$/.test(runId)
    ? (await client.from("cloud_runs").select("user_id,result").eq("id", runId).maybeSingle()).data
    : null;
  const answer = await previewLink(previewConfig((n) => Deno.env.get(n)), input, who.user.id, row);
  return json(answer.status, answer.body);
});
