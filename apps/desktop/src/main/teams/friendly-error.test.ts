import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SupabaseApi, SupabaseError, UNREACHABLE, type FetchLike } from "./supabase-api";
import { SERVER_TROUBLE, friendlyError } from "./teams-service";

// What a person sees when signing in fails, for each answer the web app met (a scripted server, as in the browser test):
// before, a server error read "The Teams server refused: Supabase answered 502." or "…: backend_unreachable".
const answering = (status: number, body: string, type = "application/json"): FetchLike =>
  (async () => new Response(body, { status, headers: { "content-type": type } })) as unknown as FetchLike;

async function signInError(fetchImpl: FetchLike): Promise<string> {
  const api = new SupabaseApi({ url: "https://example.test", publishableKey: "sb_publishable_test", source: "test" }, fetchImpl);
  try {
    await api.signInWithPassword("ny.kund@example.test", "synthetic-password");
  } catch (error) {
    return friendlyError(error);
  }
  throw new Error("signing in did not fail");
}

describe("signing in when the server fails", () => {
  it("says the server had trouble, in plain words, for 500, 502, 503 and the web server's backend_unreachable", async () => {
    expect(await signInError(answering(500, JSON.stringify({ code: 500, msg: "Internal Server Error" })))).toBe(SERVER_TROUBLE);
    expect(await signInError(answering(502, "<html><body>502 Bad Gateway</body></html>", "text/html"))).toBe(SERVER_TROUBLE);
    expect(await signInError(answering(503, ""))).toBe(SERVER_TROUBLE);
    expect(await signInError(answering(502, JSON.stringify({ error: "backend_unreachable" })))).toBe(SERVER_TROUBLE);
    expect(SERVER_TROUBLE).not.toMatch(/Supabase|Teams|backend|\d{3}/);
  });

  it("says Orqestra could not be reached when there is no answer at all", async () => {
    const offline: FetchLike = async () => { throw new TypeError("fetch failed"); };
    expect(await signInError(offline)).toBe(UNREACHABLE);
    expect(UNREACHABLE).toBe("Could not reach Orqestra. Check your internet connection and try again.");
  });

  it("keeps the words it already had for a wrong password and for too many attempts", async () => {
    expect(await signInError(answering(400, JSON.stringify({ code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" })))).toMatch(/^Wrong email or password\./);
    expect(await signInError(answering(429, JSON.stringify({ code: 429, error_code: "over_request_rate_limit", msg: "Request rate limit reached" })))).toBe("Many people are signing in right now. Wait a minute and try again.");
  });

  it("never names the Teams server in the words a person reads when signing in or signing up", () => {
    for (const code of ["signup_disabled", "email_provider_disabled", "not_signed_in", "weak_password"]) {
      expect(friendlyError(new SupabaseError("raw", 400, code))).not.toMatch(/Teams|Supabase/);
    }
    expect(friendlyError(new SupabaseError("Password is known to be weak", 422, "weak_password"))).toBe("That password is too easy to guess. Use a longer one with letters, digits and symbols.");
  });

  it("still names a refusal it does not know, so it can be reported", () => {
    expect(friendlyError(new SupabaseError("Invalid input", 422, "validation_failed"))).toBe("The Teams server refused: Invalid input");
  });
});

describe("the sign-in form while a request is on the way", () => {
  const form = readFileSync(path.join(__dirname, "../../ui/AccountWelcome.jsx"), "utf8").replace(/\r\n/g, "\n");

  it("says what each button is doing, so a slow answer does not look like nothing happened", () => {
    expect(form).toContain("const working = (pending, idle, busy) => (pending ? busy : idle);");
    for (const [idle, busy] of [["Sign in", "Signing in…"], ["Create account", "Creating account…"], ["Continue", "Checking…"], ["Register", "Registering…"], ["Send code", "Sending…"], ["Save password", "Saving…"], ["Save username", "Saving…"]]) {
      expect(form).toContain(`working(pending, '${idle}', '${busy}')`);
    }
    // No submit button keeps a fixed label.
    expect(form).not.toMatch(/type="submit"[^>]*>[A-Z][a-z ]+<\/button>/);
  });
});
