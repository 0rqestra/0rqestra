import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findProducts } from "./products";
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

describe("keys in the files a product publishes", async () => {
  it("names the file and the kind of key, never the key", async () => {
    const key = `sk-ant-${"a".repeat(40)}`;
    const root = folder({ "index.html": "<h1>Padel</h1>", "js/app.js": `const key = "${key}";` });
    const check = await publishFindings(root, ["index.html", "js/app.js"]);
    expect(check).toEqual({ checked: 2, findings: [{ file: "js/app.js", kind: "an Anthropic or OpenAI key" }] });
    expect(JSON.stringify(check)).not.toContain(key);
  });

  it("lets a Supabase key made for browsers through, and not a service key", async () => {
    const root = folder({
      "supabase.js": `createClient(url, "${jwt({ role: "anon", iss: "supabase", ref: "abcdefghijklmnop" })}")`,
      "admin.js": `createClient(url, "${jwt({ role: "service_role", iss: "supabase", ref: "abcdefghijklmnop" })}")`,
    });
    expect((await publishFindings(root, ["supabase.js", "admin.js"])).findings).toEqual([{ file: "admin.js", kind: "a Supabase service key or JWT" }]);
  });

  it("reads nothing outside the folder: no other folder, no link out, no missing file", async () => {
    const outside = folder({ "secret.js": `ghp_${"Z".repeat(36)}` });
    const root = folder({ "index.html": "<p>ok</p>" });
    try {
      fs.symlinkSync(path.join(outside, "secret.js"), path.join(root, "link.js"));
    } catch {
      // Windows without the right to make links: the other paths are still checked.
    }
    const check = await publishFindings(root, ["index.html", "link.js", "../secret.js", path.join(outside, "secret.js"), "gone.js", 7]);
    expect(check).toEqual({ checked: 1, findings: [] });
  });

  it("checks nothing when the product's folder is not on this computer", async () => {
    expect(await publishFindings(path.join(os.tmpdir(), "orq-publish-none", "x"), ["index.html"])).toEqual({ checked: 0, findings: [] });
  });
});

describe("every published file of a product is scanned", () => {
  const key = `ghp_${"Q".repeat(36)}`;

  it("reads past two hundred files, and through a large one, to a key at the end", async () => {
    const names = Array.from({ length: 450 }, (_, i) => `assets/a${String(i).padStart(3, "0")}.js`);
    const root = folder({ ...Object.fromEntries(names.map((n) => [n, "ok"])), "big.js": `${"x".repeat(5 * 1024 * 1024)} ${key}` });
    fs.writeFileSync(path.join(root, names[449]!), key);
    expect(await publishFindings(root, [...names, "big.js"])).toEqual({ checked: 451, findings: [{ file: names[449], kind: "a GitHub token" }, { file: "big.js", kind: "a GitHub token" }] });
  });

  it("finds a key that lies across two reads", async () => {
    const root = folder({ "a.js": `${" ".repeat(1024 * 1024 - 10)}${key}` });
    expect((await publishFindings(root, ["a.js"])).findings).toEqual([{ file: "a.js", kind: "a GitHub token" }]);
  });

  it("scans the whole folder of a found product, with vendored code and odd names", async () => {
    const root = folder({ "index.html": "<p>ok</p>", "my files/old (copy) å.js": key, "vendor/lib.js": key });
    const [product] = findProducts(root);
    expect((await publishFindings(root, product!.files)).findings.map((f) => f.file)).toEqual(["my files/old (copy) å.js", "vendor/lib.js"]);
  });

  it("leaves out what is never sent: secret files, dependencies, caches, the app's own folders and ignored folders", async () => {
    const root = folder({
      "index.html": "<p>ok</p>", ".env": key, "node_modules/x/i.js": key, "Pods/a.js": key, ".gradle/a.js": key, ".orqestra/a.json": key,
      ".gitignore": "local/\n*.log\n", "local/notes.js": key, "server.log": key,
    });
    const [product] = findProducts(root);
    // An ignored file may already be in the cloud project, so it is read too.
    expect((await publishFindings(root, product!.files)).findings.map((f) => f.file)).toEqual(["server.log"]);
  });

  it("skips large media, but reads text whatever it is called", async () => {
    const root = folder({ "index.html": "<p>ok</p>", "film.mp4": `\0${"x".repeat(3 * 1024 * 1024)}`, "sound.mp3": `${"x".repeat(3 * 1024 * 1024)} ${key}` });
    const [product] = findProducts(root);
    expect(await publishFindings(root, product!.files)).toEqual({ checked: 2, findings: [{ file: "sound.mp3", kind: "a GitHub token" }] });
  });

  it("does not hold up the app while it reads", async () => {
    const root = folder({ "a.js": "x".repeat(3 * 1024 * 1024) });
    let ticked = false;
    setImmediate(() => { ticked = true; });
    await publishFindings(root, ["a.js"]);
    expect(ticked).toBe(true);
  });

  it("stops at what hosting accepts, and says so", async () => {
    const root = folder({ "a.js": "ok", "b.js": "ok", "c.js": "ok" });
    expect(await publishFindings(root, ["a.js", "b.js", "c.js"], { maxFiles: 2 })).toMatchObject({ checked: 2, incomplete: "More than 2 files." });
    expect(await publishFindings(root, ["a.js", "b.js"], { maxBytes: 3 })).toMatchObject({ checked: 1, incomplete: "More than 3 bytes of files." });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("names what could not be read, without counting it as over the limits", async () => {
    const root = folder({ "index.html": "<p>ok</p>", "locked/a.js": "ok" });
    const [product] = findProducts(root);
    fs.chmodSync(path.join(root, "locked"), 0);
    try {
      expect(await publishFindings(root, product!.files)).toEqual({ checked: 1, findings: [], unread: "The folder locked could not be read." });
    } finally {
      fs.chmodSync(path.join(root, "locked"), 0o755);
    }
  });
});
