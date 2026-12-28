// Reading a project's criteria: what the browser steps may say, and what is refused.
import { describe, expect, it } from "vitest";
import { parseVerifySpec } from "./verify-spec";

const criterion = (steps: object[]) => parseVerifySpec({ criteria: [{ id: "c", title: "t", steps }] });

describe("browser steps in orqestra.verify.json", () => {
  it("reads each kind, and marks the criterion as one for a browser", () => {
    const r = criterion([
      { client: "a", open: "/" }, { client: "a", fill: "#name", text: "Ann" }, { client: "a", click: "#go" }, { client: "a", press: "ArrowRight", holdMs: 9000 },
      { client: "a", see: "#list", contains: "Ann", timeoutMs: 60000 }, { client: "a", see: "li", count: 2 }, { client: "a", read: "#code", save: "code" }, { client: "a", close: true },
    ]);
    expect(r).toMatchObject({ ok: true, criteria: [{ by: "browser" }] });
    expect(r.ok && r.criteria[0]!.browser).toEqual([
      { client: "a", kind: "open", path: "/" }, { client: "a", kind: "fill", selector: "#name", text: "Ann" }, { client: "a", kind: "click", selector: "#go" },
      { client: "a", kind: "press", key: "ArrowRight", holdMs: 2000 }, { client: "a", kind: "see", selector: "#list", contains: "Ann", timeoutMs: 10000 },
      { client: "a", kind: "see", selector: "li", count: 2 }, { client: "a", kind: "read", selector: "#code", save: "code" }, { client: "a", kind: "close" },
    ]);
  });

  it("refuses a mix with server steps, another address, an unknown key and missing parts", () => {
    for (const steps of [
      [{ client: "a", open: "/" }, { client: "a", request: "GET /" }],
      [{ client: "a", open: "//elsewhere.example/" }],
      [{ client: "a", press: "F12" }],
      [{ client: "a", fill: "#name" }],
      [{ client: "a", read: "#code" }],
      [{ client: "a", see: "x".repeat(300) }],
    ]) expect(criterion(steps).ok, JSON.stringify(steps)).toBe(false);
  });
});
