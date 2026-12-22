// The admin panel's numbers (apps/web/admin/admin-view.mjs) from an admin_overview answer.
import { describe, expect, it } from "vitest";
import { alerts, dailyRows, errorText, factorName, kpis, planRows, qrSource, secondFactor, userRow } from "../admin/admin-view.mjs";

const overview = {
  days: 30,
  users: { total: 12, new: 5, confirmed: 11, active: 4, free_held: { duplicate: 2 }, testers: 2 },
  subscriptions: { by_status: { active: 2 }, by_plan: { pro: 1, max: 1 }, cancelling: 1, mrr_cents: { usd: 12000 } },
  revenue: { by_currency: { usd: { paid_cents: 12000, refunded_cents: -2000, net_cents: 10000 } }, test_mode_cents: 10000, payments: 2, refunds: 1 },
  ai: { provider_cost_micros: 25_000_000, charged_micros: 37_500_000, free_cost_micros: 1_500_000, requests: 40 },
  margin: { revenue_usd_cents: 10000, ai_cost_usd_cents: 2500, margin_usd_cents: 7500, margin_percent: 75 },
  per_plan: [{ plan: "pro", users: 1, revenue_cents: 2000, ai_cost_micros: 5_000_000, charged_micros: 7_000_000, margin_usd_cents: 1500 }],
  daily: [{ day: "2026-12-10", signups: 2, revenue_cents: 0, ai_cost_micros: 0 }, { day: "2026-12-11", signups: 3, revenue_cents: 12000, ai_cost_micros: 25_000_000 }],
  limits: { monthly_cap_micros: 30_000_000, free_claims_per_day: 200 },
  spend_this_month: { provider_micros: 25_000_000 },
  alerts: { two_active_subscriptions: ["u1"], past_due: 1, failed_events: [{ id: "evt_1", error: "boom" }], test_payments_without_tester: 0 },
};

describe("admin panel view", () => {
  it("sums up users, subscriptions, revenue, AI cost and margin", () => {
    expect(kpis(overview).map((k) => [k.label, k.value])).toEqual([
      ["Users", "12"],
      ["Active subscriptions", "2"],
      ["Monthly recurring", "$120.00"],
      ["Revenue, 30 days", "$100.00"],
      ["AI cost, 30 days", "$25.00"],
      ["Margin", "$75.00"],
    ]);
    expect(kpis(overview)[5].hint).toBe("75.0 % of revenue");
  });

  it("lists what needs a look in plain words", () => {
    const list = alerts(overview);
    expect(list).toHaveLength(5);
    expect(list[0]).toMatch(/two subscriptions/);
    expect(list.join(" ")).toMatch(/\$25\.00 of the \$30\.00 cap/);
    expect(list.at(-1)).toMatch(/test payments/);
    expect(alerts({ alerts: {} })).toEqual([]);
  });

  it("makes table rows, newest day first", () => {
    expect(planRows(overview)[0]).toEqual({ plan: "pro", users: "1", revenue: "$20.00", aiCost: "$5.00", charged: "$7.00", margin: "$15.00" });
    expect(dailyRows(overview).map((d) => d.day)).toEqual(["2026-12-11", "2026-12-10"]);
    expect(userRow({ id: "u", email: "a@b.c", created_at: "2026-12-01T10:00:00Z", plan: "free", balance_micros: 0, confirmed: true, tester: true, free_hold: "duplicate", paid_cents: 0, ai_cost_30d_micros: 0 }).flags).toBe("tester, Same mailbox as another account");
  });

  it("says plainly when the account is not an admin", () => {
    expect(errorText("not_admin")).toBe("This account is not an Orqestra admin.");
    expect(errorText("invalid_credentials")).toBe("Wrong e-mail or password.");
    expect(errorText("admin_needs_second_factor")).toMatch(/authenticator app/);
    expect(errorText("mfa_verification_failed")).toMatch(/Wrong code/);
  });

  it("asks for the authenticator code only when a factor is verified; otherwise the password is enough (optional, 22 Dec)", () => {
    expect(secondFactor({ factors: [{ id: "f1", factor_type: "totp", status: "verified" }] })).toEqual({ step: "verify", factorId: "f1" });
    expect(secondFactor({ factors: [{ id: "p", factor_type: "phone", status: "verified" }] })).toEqual({ step: "none" });
    expect(secondFactor({})).toEqual({ step: "none" });
    expect(secondFactor(null)).toEqual({ step: "none" });
  });

  it("does not let a half-done (unverified) app stop the sign-in, also next to a verified one", () => {
    expect(secondFactor({ factors: [{ id: "f2", factor_type: "totp", status: "unverified" }] })).toEqual({ step: "none" });
    expect(secondFactor({ factors: [{ id: "f2", factor_type: "totp", status: "unverified" }, { id: "f3", factor_type: "totp", status: "verified" }] })).toEqual({ step: "verify", factorId: "f3" });
  });
});

describe("adding the authenticator app", () => {
  it("shows Supabase's raw SVG QR code as an image, not as an address on our server", () => {
    const svg = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="10"><path d="M0 0h1"/></svg>';
    const src = qrSource(svg);
    expect(src.startsWith("data:image/svg+xml;utf-8,")).toBe(true);
    expect(decodeURIComponent(src.slice("data:image/svg+xml;utf-8,".length))).toBe(svg);
    expect(qrSource("<svg viewBox='0 0 1 1'></svg>")).toMatch(/^data:image\/svg\+xml;utf-8,%3Csvg/);
    expect(qrSource("data:image/svg+xml;utf-8,%3Csvg%3E")).toBe("data:image/svg+xml;utf-8,%3Csvg%3E");
    expect(qrSource("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
  });

  it("gives no image for anything that is not a QR code, so the key under it is used", () => {
    for (const bad of ["https://evil.example/qr.svg", "javascript:alert(1)", "data:text/html,<svg>", "", null, undefined, 42]) expect(qrSource(bad)).toBe(null);
  });

  it("names every attempt differently, so a half-done attempt the same day does not block the next", () => {
    const now = new Date("2026-12-22T21:03:00Z");
    expect(factorName(now, () => 0.5)).toBe("Orqestra admin 2026-12-22 21:03 8000");
    expect(factorName(now, () => 0.1)).not.toBe(factorName(now, () => 0.2));
    expect(factorName(new Date("2026-12-22T21:04:00Z"), () => 0.5)).not.toBe(factorName(now, () => 0.5));
  });

  it("explains a name conflict and too many unfinished apps instead of showing Supabase's code", () => {
    expect(errorText("mfa_factor_name_conflict")).toMatch(/Wait five minutes/);
    expect(errorText("too_many_enrolled_mfa_factors")).toMatch(/remove them in Supabase/);
  });
});
