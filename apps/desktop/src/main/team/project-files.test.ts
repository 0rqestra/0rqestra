import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { atOnce, inSlices } from "../slices.js";
import { integrationCheck, integrationSteps } from "./execution.js";
import { projectFiles, PROJECT_LIMITS, type ProjectLimits } from "./project-files.js";
import { unusedFiles } from "./unused.js";

// The checks of a run's whole result look at every file of the project, or say which they did not.
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-project-")); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const put = (rel: string, text = "") => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const open = (limits: Partial<ProjectLimits> = {}) => atOnce(projectFiles(root, { ...PROJECT_LIMITS, ...limits }));

describe("every file of a project", () => {
  it("takes any name and any depth, build output last, without packages, links or git's own data", () => {
    for (const f of ["src/routes/[id].ts", "src/(shop)/kassa å.ts", "a/b/c/d/e/f/g/h.ts", "dist/out.js", "z.ts", "node_modules/x/i.js", ".git/config", ".storybook/main.ts"]) put(f, "x");
    if (process.platform !== "win32") fs.symlinkSync(path.join(root, "z.ts"), path.join(root, "link.ts"));
    const p = open();
    expect([...p.files].sort()).toEqual([".storybook/main.ts", "a/b/c/d/e/f/g/h.ts", "dist/out.js", "src/(shop)/kassa å.ts", "src/routes/[id].ts", "z.ts"]);
    expect(p.files.at(-1)).toBe("dist/out.js");
    expect(p.complete).toBe(true);
    expect(p.read("src/routes/[id].ts")).toBe("x");
    expect(p.left()).toBeNull();
  });

  it("says what a limit left out, and counts a file that is too large but not one that is gone", () => {
    for (let i = 0; i < 5; i++) put(`f${i}.ts`, "12345678");
    const cut = open({ files: 3 });
    expect(cut.files).toHaveLength(3);
    expect(cut.complete).toBe(false);
    expect(cut.left()).toBe("the files after the first 3 (the project is too large)");
    const small = open({ fileBytes: 4 });
    expect(small.read("f0.ts")).toBeNull();
    fs.rmSync(path.join(root, "f1.ts"));
    expect(small.read("f1.ts")).toBeNull();
    expect(small.left()).toBe("1 file that could not be read");
    expect(small.left(1200)).toBe("1,201 files that could not be read in time");
  });
});

describe("the integration check of a large project", () => {
  const check = (limits: Partial<ProjectLimits> = {}) => {
    const p = open(limits);
    return integrationCheck({ files: p.files, read: p.read, written: new Map([["aa.ts", "t1"]]), complete: p.complete, late: p.late, left: p.left });
  };

  it("finds a problem in the last of 2,500 files, and in one with an odd name eight folders down", () => {
    put("aa.ts", 'export const total = 1;');
    for (let i = 0; i < 2500; i++) put(`m/f${String(i).padStart(4, "0")}.ts`, "export const x = 1;");
    put("z/z.ts", 'import { sum } from "../aa";');
    put("z/1/2/3/4/5/6/[id].ts", 'import { sum } from "../../../../../../../aa";');
    expect(check()).toMatchObject({ state: "failed", problems: [{ file: "z/1/2/3/4/5/6/[id].ts", owner: "t1" }, { file: "z/z.ts", owner: "t1" }] });
  });

  it("never passes, and never calls a file missing, on a list that stopped early", () => {
    put("aa.ts", 'import { y } from "./z/there";\nimport { x } from "./b";\nexport const total = x + y;');
    put("b.ts", "export const x = 1;");
    put("z/there.ts", "export const y = 1;");
    const r = check({ files: 2 });
    expect(r.problems).toEqual([]);
    expect(r.state).toBe("blocked");
    expect(r.note).toMatch(/^Not everything was checked: the files after the first 2 /);
    expect(check({ ms: -1 }).state).toBe("blocked");
    expect(check().state).toBe("passed");
  });

  it("gives the same answer a little at a time, and stops when asked", async () => {
    put("aa.ts", "export const total = 1;");
    for (let i = 0; i < 300; i++) put(`f${i}.ts`, 'import { total } from "./aa";\n'.concat("const a = 1;\n".repeat(300)));
    const p = open();
    const input = { files: p.files, read: p.read, written: new Map([["aa.ts", "t1"]]) };
    let turns = 0;
    let on = true;
    const tick = () => { turns += 1; if (on) setImmediate(tick); };
    setImmediate(tick);
    // A pause at every file: how many fit in a piece of the usual length depends on the computer.
    expect(await inSlices(integrationSteps(input), () => false, 0)).toEqual(integrationCheck(input));
    on = false;
    expect(turns).toBeGreaterThan(300);
    expect(await inSlices(integrationSteps(input), () => true, 0)).toBeNull();
  });
});

describe("the check for files nothing uses", () => {
  const PAGE = { "index.html": '<script src="main.js"></script>', "main.js": "start();", "cart.js": "export function cart() {}" };
  const check = (files: Record<string, string>, more = {}) => unusedFiles({ files: Object.keys(files), read: (p) => files[p] ?? null, created: new Set(["cart.js"]), ...more });

  it("claims nothing when a file was not read in time, and says how many", () => {
    expect(check(PAGE).unused).toHaveLength(1);
    let n = 0;
    expect(check(PAGE, { late: () => (n += 1) > 2 })).toMatchObject({ unused: [], entries: [], unread: 1 });
  });

  it("takes a very large file that names the new one as a use of it", () => {
    const large = "x();\n".repeat(500_000);
    expect(check({ ...PAGE, "main.js": `${large}load("cart")` }).unused).toEqual([]);
    expect(check({ ...PAGE, "main.js": large }).unused).toHaveLength(1);
  });
});
