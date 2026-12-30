import { describe, expect, it } from "vitest";
import { conflictText, merge3 } from "./merge.js";

const base = ["const a = 1;", "", "function join() {}", "", "function leave() {}", ""].join("\n");

describe("merge3", () => {
  it("keeps both sides' changes to different lines", () => {
    const mine = base.replace("function leave() {}", "function leave() { left(); }");
    const theirs = base.replace("const a = 1;", "const a = 2;");
    expect(merge3(base, mine, theirs)).toEqual({ ok: true, content: theirs.replace("function leave() {}", "function leave() { left(); }") });
  });

  it("keeps lines both sides added at different places", () => {
    const merged = merge3(base, `// mine\n${base}`, `${base}// theirs\n`);
    expect(merged).toEqual({ ok: true, content: `// mine\n${base}// theirs\n` });
  });

  it("reports a conflict when both changed the same line, and keeps both versions", () => {
    const merged = merge3(base, base.replace("const a = 1;", "const a = 2;"), base.replace("const a = 1;", "const a = 3;"));
    expect(merged).toEqual({ ok: false, conflicts: [{ mine: "const a = 2;", theirs: "const a = 3;" }] });
    if (!merged.ok) expect(conflictText("a.js", merged.conflicts)).toContain("const a = 3;");
  });

  it("applies the same change once", () => {
    const both = base.replace("const a = 1;", "const a = 2;");
    expect(merge3(base, both, both)).toEqual({ ok: true, content: both });
  });

  it("takes the other side when one changed nothing, keeping the file's line endings", () => {
    const crlf = base.replace(/\n/g, "\r\n");
    expect(merge3(base, base.replace("const a = 1;", "const a = 2;"), crlf)).toEqual({ ok: true, content: crlf.replace("const a = 1;", "const a = 2;") });
  });

  it("does not guess on two insertions at one place", () => {
    expect(merge3(base, `// mine\n${base}`, `// theirs\n${base}`).ok).toBe(false);
  });
});
