import { describe, expect, it } from "vitest";
import { tokenProblem, WorkerSession } from "./worker-session";

const body = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (claims: object) => `h.${body(claims)}.s`;
const WORKER = { role: "cloud_worker", worker_id: "w1", worker_until: 0 };

// Supabase Auth: a password grant and a refresh grant, each answered from a list.
function auth(answers: { status: number; claims?: object }[]) {
  const calls: string[] = [];
  const fetchFake = (async (url: string, init: { body?: string }) => {
    const grant = new URL(url).searchParams.get("grant_type") ?? "";
    calls.push(`${grant}:${Object.keys(JSON.parse(init.body ?? "{}")).sort().join(",")}`);
    const a = answers.shift() ?? { status: 500 };
    if (a.status !== 200) return new Response(JSON.stringify({ error: "nope", access_token: "leak" }), { status: a.status });
    return new Response(JSON.stringify({ access_token: token(a.claims ?? WORKER), refresh_token: `r${calls.length}`, expires_in: 3600 }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchFake };
}
const session = (fetchFake: typeof fetch, now = () => 0) =>
  new WorkerSession({ url: "https://x.supabase.co/", apiKey: "pk", email: "w@x.test", password: "p".repeat(30), workerId: "w1", fetch: fetchFake, now });

describe("the worker's session", () => {
  it("signs in, keeps a cloud_worker token for itself, and renews it with the refresh token", async () => {
    const a = auth([{ status: 200 }, { status: 200, claims: { ...WORKER, worker_until: 5 * 86_400 } }]);
    const s = session(a.fetchFake);
    await s.start();
    expect(s.claims()).toMatchObject({ role: "cloud_worker", worker_id: "w1" });
    await s.renew();
    s.stop();
    expect(a.calls).toEqual(["password:email,password", "refresh_token:refresh_token"]);
    expect(s.daysLeft()).toBe(5);
  });

  it("signs in again when the refresh token no longer works, and stops when the worker is revoked", async () => {
    const a = auth([{ status: 200 }, { status: 400 }, { status: 200, claims: { role: "anon" } }]);
    const s = session(a.fetchFake);
    await s.start();
    await expect(s.renew()).rejects.toThrow(/revoked/);
    s.stop();
    expect(a.calls.map((c) => c.split(":")[0])).toEqual(["password", "refresh_token", "password"]);
  });

  it("refuses to start as an ordinary user, as another worker, or when Auth says no, and never shows Auth's answer", async () => {
    await expect(session(auth([{ status: 200, claims: { role: "authenticated" } }]).fetchFake).start()).rejects.toThrow(/access token hook/);
    await expect(session(auth([{ status: 200, claims: { role: "cloud_worker", worker_id: "w2" } }]).fetchFake).start()).rejects.toThrow(/"w2"/);
    const refused = session(auth([{ status: 400 }]).fetchFake).start();
    await expect(refused).rejects.toThrow(/refused the worker's sign-in \(400\)/);
    await expect(refused).rejects.not.toThrow(/leak/);
  });

  it("wants the role the worker is meant to have: a hosting worker's token is not a cloud worker's, and the other way round", () => {
    const hosting = (over: object = {}) => token({ role: "hosting_worker", worker_id: "w1", ...over });
    expect(tokenProblem(hosting(), "w1", "hosting_worker")).toBeNull();
    expect(tokenProblem(hosting(), "w1")).toMatch(/not "cloud_worker"/);
    expect(tokenProblem(token(WORKER), "w1", "hosting_worker")).toMatch(/not "hosting_worker".*hosting_access_token_hook/);
    expect(tokenProblem(token({ role: "anon" }), "w1", "hosting_worker")).toMatch(/admin_hosting_worker_register/);
    expect(tokenProblem(hosting({ worker_id: "w2" }), "w1", "hosting_worker")).toMatch(/"w2"/);
  });

  it("names what is wrong with a token", () => {
    expect(tokenProblem("x", "w1")).toMatch(/cannot read/);
    expect(tokenProblem(token(WORKER), "w1")).toBeNull();
  });
});
