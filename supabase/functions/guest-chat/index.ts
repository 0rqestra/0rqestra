// Supabase Edge Function: POST …/guest-chat for visitors without an account (core.ts, docs/gastlage-forslag.md).
// Off until Philip approves it. Then, typed in a terminal or set in the Dashboard (never in git):
//   supabase secrets set GUEST_CHAT_ENABLED=true TURNSTILE_SECRET_KEY=<the widget's secret>
// CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are the ones the AI gateway already uses (Workers AI, free plan).
// Deployed without JWT verification (guests have no sign-in); the service key is used only for the three guest_chat_* RPCs.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { guestConfig, handleGuest } from "./core.ts";

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(404, { error: "not_found" });
  const url = Deno.env.get("SUPABASE_URL");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !service) return json(503, { error: "guest_off" });
  if (Number(req.headers.get("content-length") ?? 0) > 64_000) return json(413, { error: "invalid_request" });
  let input: unknown;
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "invalid_request" });
  }
  const admin = createClient(url, service, { auth: { persistSession: false } });
  const answer = await handleGuest(guestConfig((n) => Deno.env.get(n)), input, {
    fetch,
    rpc: async (name, args) => {
      const r = await admin.rpc(name, args);
      return r.error ? null : (r.data as Record<string, unknown> | null) ?? {};
    },
  });
  return json(answer.status, answer.body);
});
