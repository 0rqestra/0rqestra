// The container the browser checks run in: what docker is asked for, what is mounted, and what happens when it is not there.
// The real container is run in browser-box.real.test.ts; here docker is stood in for.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Docker, DockerResult } from "../docker";
import { BROWSER_IMAGE, browserBox } from "./browser-box";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "orq-box-")); dirs.push(d); return d; };

const ok = (stdout = ""): DockerResult => ({ code: 0, stdout, stderr: "" });
const answer = 'noise\nORQ_BROWSER {"console":{"ok":true,"detail":"No errors."},"results":[{"id":"ui","ok":false,"detail":"Step 2"}]}\n';

function fake(o: { image?: boolean; output?: DockerResult; delay?: number } = {}) {
  const calls: string[][] = [];
  const mounted: Record<string, string>[] = [];
  let present = o.image ?? true;
  let running = 0;
  let most = 0;
  const docker: Docker = {
    async run(args) {
      calls.push(args);
      if (args[0] === "image") return present ? ok("sha256:1") : { code: 1, stdout: "", stderr: "No such image" };
      if (args[0] === "pull") { present = true; return ok(); }
      if (args[0] !== "run") return ok();
      running++;
      most = Math.max(most, running);
      const dir = args[args.indexOf("-v") + 1]!.replace(/:\/check:ro$/, ""); // the folder has a colon of its own on Windows
      const files: Record<string, string> = {};
      for (const name of fs.readdirSync(dir, { recursive: true }) as string[]) if (fs.statSync(path.join(dir, name)).isFile()) files[name.replaceAll("\\", "/")] = fs.readFileSync(path.join(dir, name), "utf8");
      mounted.push(files);
      await new Promise((r) => setTimeout(r, o.delay ?? 0));
      running--;
      return o.output ?? ok(answer);
    },
    start: () => { throw new Error("not used"); },
  };
  return { docker, calls, mounted, most: () => most };
}

const app = { project: "p1-abc", version: 3, network: "orq-hnet-p1-abc", origin: "http://172.18.0.2:3000", root: null };
const input = { console: true, consolePath: "/", criteria: [{ id: "ui", steps: [] }] };
const box = (f: ReturnType<typeof fake>, root = temp()) => browserBox({ docker: f.docker, root, user: "1000:1000", runtime: "runsc", worker: "dev-1" });

describe("the browser container", () => {
  it("runs the script locked down on the app's network, with only its own folder mounted, and reads the answer", async () => {
    const root = temp();
    const f = fake();
    const b = box(f, root);
    await b.prepare();
    expect(await b.forApp(app)(input)).toEqual({ console: { ok: true, detail: "No errors." }, results: [{ id: "ui", ok: false, detail: "Step 2" }] });
    const run = f.calls.find((c) => c[0] === "run")!;
    const line = run.join(" ");
    expect(line).toContain("--network orq-hnet-p1-abc");
    for (const part of ["--rm", "--read-only", "--cap-drop ALL", "--security-opt no-new-privileges", "--user 1000:1000", "--runtime runsc", "--memory 1024m", "--cpus 1", "--oom-score-adj 800", "--name orq-check-p1-abc-v3", "label=dev.orqestra.worker=dev-1"].map((p) => p.replace("label=", "--label "))) expect(line).toContain(part);
    expect(run.filter((a) => a === "-v")).toHaveLength(1);
    expect(line).toMatch(/-v [^ ]+:\/check:ro mcr\.microsoft\.com\/playwright:[^ ]+ node \/check\/runner\.js \/check\/input\.json$/);
    expect(JSON.parse(f.mounted[0]!["input.json"]!)).toMatchObject({ origin: app.origin, root: null, console: true, criteria: input.criteria });
    expect(f.mounted[0]!["runner.js"]).toContain("remote-debugging-pipe");
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("gives a page of files a copy of them and no network at all", async () => {
    const site = temp();
    fs.writeFileSync(path.join(site, "index.html"), "<h1>hi</h1>");
    const f = fake();
    const b = box(f);
    await b.prepare();
    await b.forApp({ ...app, network: null, origin: null, root: site })(input);
    expect(f.calls.find((c) => c[0] === "run")!.join(" ")).toContain("--network none");
    expect(f.mounted[0]!["site/index.html"]).toBe("<h1>hi</h1>");
    expect(JSON.parse(f.mounted[0]!["input.json"]!)).toMatchObject({ origin: null, root: "/check/site" });
  });

  it("fetches the browser once when it is missing, and runs one check at a time", async () => {
    const f = fake({ image: false, delay: 20 });
    const b = box(f);
    await Promise.all([b.forApp(app)(input), b.forApp({ ...app, version: 4 })(input)]);
    expect(f.calls.filter((c) => c[0] === "pull")).toEqual([["pull", "--quiet", BROWSER_IMAGE]]);
    expect(f.calls.filter((c) => c[0] === "run")).toHaveLength(2);
    expect(f.most()).toBe(1);
  });

  it("is an error of the check, not of the app, when the script gives no answer", async () => {
    const f = fake({ output: { code: 1, stdout: 'ORQ_BROWSER {"fatal":"the app cannot be reached"}\n', stderr: "" } });
    const b = box(f);
    await b.prepare();
    await expect(b.forApp(app)(input)).rejects.toThrow("the app cannot be reached");
  });
});

// Without the image the real browser tests are skipped, and a skipped test says nothing: every CI job that runs them fetches it.
describe("the CI jobs that run the real container tests", () => {
  const workflow = fs.readFileSync(path.resolve(__dirname, "../../../../.github/workflows/cloud.yml"), "utf8");
  const jobs = workflow.split(/\r?\n(?= {2}[a-z][a-z0-9_-]*:\r?\n)/).slice(1);

  it("fetch the browser image", () => {
    const real = jobs.filter((job) => job.includes('ORQ_CLOUD_DOCKER') && /vitest run apps\/cloud\/src(\s|$|\/hosting)/m.test(job));
    expect(real.length).toBeGreaterThan(0);
    for (const job of real) expect(job).toContain(`docker pull ${BROWSER_IMAGE}`);
  });
});
