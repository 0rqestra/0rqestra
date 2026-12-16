import { describe, expect, it } from "vitest";
import { asSignInProblem, isAuthProblem } from "./auth-failure";

const failed = (message: string, reason: "provider_error" | "crashed" | "usage_limit" = "provider_error") => ({ type: "failed" as const, reason, message, text: "" });

describe("sign-in problems while answering", () => {
  it("recognises an expired OAuth session and other refusals", () => {
    for (const m of ["Failed to authenticate. API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"OAuth session expired\"}}", "OAuth token has expired", "Invalid API key · Please run /login", "Not logged in", "401 Unauthorized", "refresh token was revoked"]) {
      expect(isAuthProblem(m), m).toBe(true);
    }
    for (const m of ["Claude Code stopped sending its answer (nothing for 120 seconds).", "You've hit your usage limit", "Overloaded", "No answer within the time limit."]) {
      expect(isAuthProblem(m), m).toBe(false);
    }
  });
  it("turns it into not_signed_in with how to sign in again, and leaves everything else alone", () => {
    const e = asSignInProblem(failed("Failed to authenticate: OAuth session expired"), "claude");
    expect(e.reason).toBe("not_signed_in");
    expect(e.message).toContain("Claude Code's sign-in has expired");
    expect(e.message).toContain("/login");
    expect(asSignInProblem(failed("Codex stopped without an answer. 401 Unauthorized", "crashed"), "codex").message).toContain("codex login");
    const limit = failed("usage limit reached", "usage_limit");
    expect(asSignInProblem(limit, "claude")).toBe(limit);
    const other = failed("Overloaded");
    expect(asSignInProblem(other, "claude")).toBe(other);
  });
});
