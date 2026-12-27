import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NOT_ON_SERVER, SupabaseApi, SupabaseError, UNREACHABLE, type FetchLike } from "./supabase-api";
import { SERVER_TROUBLE, friendlyError, weakPasswordText } from "./teams-service";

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
    expect(friendlyError(new SupabaseError("Password is known to be weak", 422, "weak_password"))).toBe("That password has appeared in a data leak elsewhere. Choose another one.");
  });

  it("still names a refusal it does not know, so it can be reported", () => {
    expect(friendlyError(new SupabaseError("Invalid input", 422, "validation_failed"))).toBe("The server refused: Invalid input");
  });
});

describe("a feature whose database update the server does not have yet", () => {
  // PostgREST's own answers when a function or a table is not there, as a server answers before a migration is applied.
  const NO_FUNCTION = JSON.stringify({ code: "PGRST202", details: "Searched for the function public.set_live_mode with parameters p_mode, p_project_id", hint: null, message: "Could not find the function public.set_live_mode(p_mode, p_project_id) in the schema cache" });
  const NO_TABLE = JSON.stringify({ code: "PGRST205", details: null, hint: null, message: "Could not find the table 'public.live_notes' in the schema cache" });

  async function rpcError(body: string): Promise<unknown> {
    const api = new SupabaseApi({ url: "https://example.test", publishableKey: "sb_publishable_test", source: "test" }, answering(404, body));
    try {
      await api.rpc("access-token", "set_live_mode", { p_mode: "watch" });
    } catch (error) {
      return error;
    }
    throw new Error("the call did not fail");
  }

  it("says Orqestra's server cannot do it yet, never the server's message with the function's name", async () => {
    for (const body of [NO_FUNCTION, NO_TABLE]) {
      const text = friendlyError(await rpcError(body));
      expect(text).toBe(NOT_ON_SERVER);
      expect(text).not.toMatch(/schema cache|public\.|refused|Teams server|migration|\.sql/);
    }
    // Postgres' own codes, for a function, a table and a column that is not there.
    expect(friendlyError(new SupabaseError("function public.x() does not exist", 404, "42883"))).toBe(NOT_ON_SERVER);
    expect(friendlyError(new SupabaseError('relation "public.x" does not exist', 400, "42P01"))).toBe(NOT_ON_SERVER);
    expect(friendlyError(new SupabaseError("column shared_projects.live_mode does not exist", 400, "42703"))).toBe(NOT_ON_SERVER);
  });
});

describe("a password the server finds too weak", () => {
  // Supabase's own messages (auth's password check): the rules it broke, one after the other, with the characters listed.
  const LOWER = "abcdefghijklmnopqrstuvwxyz", UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ", DIGITS = "0123456789", SYMBOLS = "!@#$%^&*()_+-=[]{};'\\:\"|<>?,./`~";

  it("says which kinds of characters are missing, in words", () => {
    expect(weakPasswordText(`Password should contain at least one character of each: ${LOWER}, ${UPPER}, ${DIGITS}.`)).toBe("Your password needs a lower-case letter, a capital letter and a digit.");
    expect(weakPasswordText(`Password should contain at least one character of each: ${LOWER}, ${UPPER}, ${DIGITS}, ${SYMBOLS}.`)).toBe("Your password needs a lower-case letter, a capital letter, a digit and a symbol such as ! or #.");
    expect(weakPasswordText(`Password should contain at least one character of each: ${LOWER}${UPPER}, ${DIGITS}.`)).toBe("Your password needs a letter and a digit.");
  });

  it("says how long it must be, and when it appeared in a leak elsewhere", () => {
    expect(weakPasswordText("Password should be at least 12 characters.")).toBe("Use at least 12 characters.");
    expect(weakPasswordText("Password is known to be weak and easy to guess, please choose a different one.")).toBe("That password has appeared in a data leak elsewhere. Choose another one.");
    expect(weakPasswordText(`Password should be at least 10 characters. Password should contain at least one character of each: ${LOWER}, ${UPPER}, ${DIGITS}.`)).toBe("Use at least 10 characters. Your password needs a lower-case letter, a capital letter and a digit.");
  });

  it("falls back to the general advice for a message it does not know, and is used when signing in fails the same way", () => {
    expect(weakPasswordText("Something new")).toBe("That password is too easy to guess. Use a longer one with letters, digits and symbols.");
    expect(friendlyError(new SupabaseError("Password should be at least 12 characters.", 422, "weak_password"))).toBe("Use at least 12 characters.");
  });

  it("is what registering and setting a new password say, never the server's list of characters", () => {
    const service = readFileSync(path.join(__dirname, "teams-service.ts"), "utf8");
    expect(service.match(/error\.code === "weak_password"\) throw new Error\(weakPasswordText\(error\.message\), \{ cause: error \}\);/g)).toHaveLength(2);
    expect(service).not.toContain("needs a stronger password");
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
