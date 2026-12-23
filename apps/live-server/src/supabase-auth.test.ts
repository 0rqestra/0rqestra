import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startFakeSupabase, type FakeSupabase } from "./fake-supabase.fixture.js";
import { supabaseVerifier, type Verifier } from "./supabase-auth.js";

// Which hosting worker a token belongs to: Supabase decides, over real HTTP to a stand-in. The same question to the real functions in a real
// PostgreSQL is in apps/cloud/src/dev-hosting-worker.pg.test.ts.

let supa: FakeSupabase;
let verifier: Verifier;
beforeEach(async () => {
  supa = await startFakeSupabase();
  verifier = supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" });
});
afterEach(() => supa.close());

const refusal = (token: string) => verifier.verifyWorker(token).then(() => "accepted", (e: { code?: string }) => e.code);

describe("a hosting worker's session", () => {
  it("is accepted with the worker's own name and the time it ends", async () => {
    const { workerId, expiresAt } = await verifier.verifyWorker(supa.workerToken("dev-hosting-1", 600));
    expect(workerId).toBe("dev-hosting-1");
    expect(Math.abs(expiresAt - Date.now() - 600_000)).toBeLessThan(5_000);
  });

  it("is refused for a person, for a worker that was revoked, and for one that has ended", async () => {
    expect(await refusal(supa.token("a0000000-0000-4000-8000-000000000001"))).toBe("invalid_session");
    expect(await refusal(supa.workerToken("dev-hosting-1", -5))).toBe("session_expired");
    const token = supa.workerToken("dev-hosting-1");
    expect(await refusal(token)).toBe("accepted");
    supa.revokeWorker("dev-hosting-1");
    expect(await refusal(token)).toBe("invalid_session");
  });

  it("is refused when a token only says that it is a worker's, and is not a yes when Supabase cannot answer", async () => {
    const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const forged = `${part({ alg: "HS256" })}.${part({ role: "hosting_worker", worker_id: "dev-hosting-1", exp: Math.floor(Date.now() / 1000) + 600 })}.x`;
    expect(await refusal(forged)).toBe("invalid_session");
    const token = supa.workerToken("dev-hosting-1");
    supa.setDown(true);
    expect(await refusal(token)).toBe("auth_unavailable");
  });
});
