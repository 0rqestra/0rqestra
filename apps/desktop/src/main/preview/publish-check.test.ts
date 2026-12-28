import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { publishFindings } from "./publish-check";

// Fake keys are put together here, so the source holds no whole key.
const jwt = (payload: object) => ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", Buffer.from(JSON.stringify(payload)).toString("base64url"), "s".repeat(32)].join(".");
const dirs: string[] = [];
const folder = (files: Record<string, string>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-publish-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
};
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe("keys in the files a product publishes", () => {
  it("names the file and the kind of key, never the key", () => {
    const key = `sk-ant-${"a".repeat(40)}`;
    const root = folder({ "index.html": "<h1>Padel</h1>", "js/app.js": `const key = "${key}";` });
    const check = publishFindings(root, ["index.html", "js/app.js"]);
    expect(check).toEqual({ checked: 2, findings: [{ file: "js/app.js", kind: "an Anthropic or OpenAI key" }] });
    expect(JSON.stringify(check)).not.toContain(key);
  });

  it("lets a Supabase key made for browsers through, and not a service key", () => {
    const root = folder({
      "supabase.js": `createClient(url, "${jwt({ role: "anon", iss: "supabase", ref: "abcdefghijklmnop" })}")`,
      "admin.js": `createClient(url, "${jwt({ role: "service_role", iss: "supabase", ref: "abcdefghijklmnop" })}")`,
    });
    expect(publishFindings(root, ["supabase.js", "admin.js"]).findings).toEqual([{ file: "admin.js", kind: "a Supabase service key or JWT" }]);
  });

  it("reads nothing outside the folder: no other folder, no link out, no missing file", () => {
    const outside = folder({ "secret.js": `ghp_${"Z".repeat(36)}` });
    const root = folder({ "index.html": "<p>ok</p>" });
    try {
      fs.symlinkSync(path.join(outside, "secret.js"), path.join(root, "link.js"));
    } catch {
      // Windows without the right to make links: the other paths are still checked.
    }
    const check = publishFindings(root, ["index.html", "link.js", "../secret.js", path.join(outside, "secret.js"), "gone.js", 7]);
    expect(check).toEqual({ checked: 1, findings: [] });
  });

  it("checks nothing when the product's folder is not on this computer", () => {
    expect(publishFindings(path.join(os.tmpdir(), "orq-publish-none", "x"), ["index.html"])).toEqual({ checked: 0, findings: [] });
  });
});
