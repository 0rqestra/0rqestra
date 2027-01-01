// Visual quality control of the finished product. Once a run's other checks pass, the app opens each product it can
// show (a web page, a Markdown document) in a hidden, locked window (preview/capture.ts), takes pictures at desktop and
// phone size, and a reviewer that can see pictures judges them against the user's goal and the plan's brief. Concrete
// problems go back to the tasks that wrote the product, at most VISUAL_ROUNDS times; after that the product is reported
// as checked with what remains, never as failed work and never silently. This file is the logic without Electron.
import { createHash } from "node:crypto";
import { capabilitiesOf, qualified, type Qualified } from "./assignment";
import { fileVersions, listFiles } from "./workspace";
import type { Plan, PlanBrief, PlanProduct, PlanTask } from "./plan";
import { requestText, rubricText, type PromptParts } from "./prompts";
import type { Attachment as Picture } from "../attachments";
import { resolveRunSpec } from "../preview/run-spec";

// Improvement rounds per product: the findings of a look go back at most this often.
export const VISUAL_ROUNDS = 2;

// What the capture shows: each picture's size and when it is taken after the page loaded.
export interface ShotSpec { name: string; width: number; height: number; afterMs: number; what: string }
export const SETTLE_MS = 800;
export const LATER_MS = 3000;
const DESKTOP: ShotSpec = { name: "desktop", width: 1280, height: 800, afterMs: SETTLE_MS, what: "desktop window, 1280×800, right after the page loaded" };
const PHONE: ShotSpec = { name: "phone", width: 390, height: 844, afterMs: SETTLE_MS, what: "phone screen, 390×844, right after the page loaded" };
const LATER: ShotSpec = { name: "desktop-later", width: 1280, height: 800, afterMs: LATER_MS, what: `desktop window, 1280×800, ${LATER_MS / 1000} seconds after the page loaded (for a page that moves or changes by itself)` };

// What the app's capture (preview/capture.ts in the desktop app) is asked for and gives back. null: it could not show
// the product (the reason is said instead of a look). Without it (the web app, tests) there is no visual check.
// folder is the folder that is served (a build's dist folder for a built page); an "app" is started by its package.json
// script in the app's locked sandbox (main/sandbox) and shown from there, then stopped. probe: after the pictures, the
// page is exercised (keys, a click, timed frames) and what happened comes back as `probe`.
export interface CaptureRequest { workspace: string; folder: string; entry: string; kind: "web" | "document" | "app"; shots: ShotSpec[]; projectId?: string; productId?: string; script?: string; probe?: boolean }
export interface CaptureResult {
  shots: Picture[];
  consoleErrors: string[];
  failedRequests: string[];
  // What the interaction probe found (data, measured by the app, not judged): see InteractionProbe.
  probe?: InteractionProbe | null;
  // The product could not be shown for a reason outside it (no sandbox, Docker not running): said as the skip's reason.
  unavailable?: string;
  // An app that did not install or start in the sandbox: a problem of the product, sent to the team like a finding.
  startFailure?: string;
}
export type CaptureProduct = (request: CaptureRequest) => Promise<CaptureResult | null>;

// The interaction probe (preview/capture.ts): after load the app presses Enter and Space, clicks the most prominent button
// or link (or the middle of a canvas), holds arrow keys and WASD for a few seconds, and compares frames. Shares are of
// sampled pixels that changed between two frames (0 to 1); null where it could not be measured.
export interface InteractionProbe {
  // The page showed one flat colour after it loaded (nothing drawn).
  blank: boolean | null;
  canvas: boolean;
  // Animation frames per second the page managed (requestAnimationFrame over about a second), for a page with a canvas.
  fps: number | null;
  changedWithoutInput: number | null;
  changedAfterInput: number | null;
  // Frames changed clearly more after the input than without it; null when the page moves so much by itself that it cannot be told.
  respondsToInput: boolean | null;
  // What was done, in order ("pressed Enter", "clicked the button \"Start\"").
  actions: string[];
  // Errors the page wrote after the input started.
  errorsAfterInput: string[];
  // The names of the pictures taken during the input.
  frames: string[];
}

// A product the app can show and look at.
export interface VisualTarget {
  id: string;
  name: string;
  folder: string;
  // The file that is opened: the page's index.html, or the Markdown document.
  entry: string;
  kind: "web" | "document" | "app";
  // A page with scripts or a canvas: it gets a second picture after a short wait.
  interactive: boolean;
  // The folder that is served when it is not the product's folder (a build's output, such as game/dist).
  root?: string;
  // An app: the package.json script the sandbox starts it with, and why (preview/run-spec.ts).
  script?: string;
  how?: string;
}

// The id of the one "skipped" note of a run with nothing to look at (no product id can start with "_").
export const NO_PRODUCT = "_run";

// A product the run changed that the app does not look at, and why (said in the run's summary).
export interface VisualSkip { id: string; name: string; reason: string }

// No longer a skip: an app is started in the sandbox and looked at (kind "app"). Kept so older saved notes still read.
export const SKIP_APP = "it is a Node app with a dev server, which runs only when you start it in the preview; the app does not start agents' code by itself to look at it";
export const SKIP_BINARY_DOCUMENT = "PDF and Word documents are not rendered for a visual check yet; only Markdown documents are";
export const SKIP_NO_PAGE = "its folder has no index.html to open";

const within = (file: string, folder: string) => folder === "" || file.toLowerCase().startsWith(`${folder.toLowerCase()}/`);
const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
const CANONICAL_DOC = /(^|\/)(rapport|report|index|main|document|dokument|essay|uppsats|readme)\.md$/i;

// The plan's products that this run wrote files for, split into those the app can look at and those it cannot (with
// the reason). written: the files the run wrote (project-relative); read: a file's text, or null when it is missing.
// How a product runs comes from one place (preview/run-spec.ts): orqestra.json, the plan's run, package.json, index.html.
// A page of files (or a build's output that is there) is opened from the files; an app with a script is started in the
// sandbox; anything else is skipped with what is missing.
export function visualTargets(products: PlanProduct[] | undefined, written: string[], read: (rel: string) => string | null): { targets: VisualTarget[]; skipped: VisualSkip[] } {
  const targets: VisualTarget[] = [];
  const skipped: VisualSkip[] = [];
  for (const p of products ?? []) {
    const own = written.filter((f) => within(f, p.folder));
    if (!own.length) continue;
    if (p.kind === "document") {
      const md = own.filter((f) => /\.md$/i.test(f)).sort((a, b) => Number(CANONICAL_DOC.test(b)) - Number(CANONICAL_DOC.test(a)) || a.localeCompare(b))[0];
      if (md) targets.push({ id: p.id, name: p.name, folder: p.folder, entry: md, kind: "document", interactive: false });
      else skipped.push({ id: p.id, name: p.name, reason: SKIP_BINARY_DOCUMENT });
      continue;
    }
    const spec = resolveRunSpec({ read: (rel) => read(join(p.folder, rel)), declared: p.run ?? null });
    if (spec.how === "static" && spec.builtDir !== null) {
      const root = spec.builtDir === "." ? p.folder : join(p.folder, spec.builtDir);
      const entry = join(root, "index.html");
      const html = read(entry) ?? "";
      const interactive = own.some((f) => /\.(m?js|ts)$/i.test(f)) || /<script|<canvas/i.test(html);
      targets.push({ id: p.id, name: p.name, folder: p.folder, entry, kind: "web", interactive, ...(root !== p.folder ? { root, how: spec.reason } : {}) });
      continue;
    }
    if (spec.script) {
      targets.push({ id: p.id, name: p.name, folder: p.folder, entry: join(p.folder, "package.json"), kind: "app", interactive: true, script: spec.script, how: spec.reason });
      continue;
    }
    const nothing = read(join(p.folder, "package.json")) === null && read(join(p.folder, "orqestra.json")) === null && !p.run;
    skipped.push({ id: p.id, name: p.name, reason: nothing ? SKIP_NO_PAGE : spec.reason.replace(/^unknown: /, "") });
  }
  return { targets, skipped };
}

// The pictures taken of a product: desktop and phone, and for a page that moves (and every app) a second desktop picture later.
export function shotsFor(target: VisualTarget): ShotSpec[] {
  return target.interactive ? [DESKTOP, PHONE, LATER] : [DESKTOP, PHONE];
}

// A version of the product's files as they are now: a new look is needed only when it changed.
export function productSignature(workspace: string, folder: string): string {
  const files = listFiles(workspace, 2000).filter((f) => within(f, folder)).sort();
  const versions = fileVersions(workspace, files);
  return createHash("sha256").update(files.map((f) => `${f}\0${versions.get(f) ?? ""}`).join("\n")).digest("hex");
}

// Who looks: an agent that may review and whose AI takes pictures, a Reviewer first (assignment.ts order).
export function visualReviewer<T extends Qualified>(agents: T[], takesImages: (agent: T) => boolean, usable: (agent: T) => boolean = () => true): T | null {
  const reviewers = qualified(agents.filter((a) => usable(a) && capabilitiesOf(a).includes("review")), { capabilities: ["review"], permissions: [], role: "Reviewer" });
  return reviewers.filter(takesImages).sort((a, b) => Number(b.role === "Reviewer") - Number(a.role === "Reviewer"))[0] ?? null;
}

// The tasks that get the findings: those that wrote the product's files, narrowed to the ones whose files the findings
// name when they name any. writerOf: lowercase path -> task id; filesOf: the files a task delivered.
export function visualOwners(target: VisualTarget, tasks: PlanTask[], writerOf: Map<string, string>, filesOf: (taskId: string) => string[], problems: string[]): string[] {
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  const owners = [...new Set([...writerOf].filter(([p]) => within(p, target.folder)).map(([, id]) => id))].filter((id) => order.has(id));
  const named = owners.filter((id) => filesOf(id).some((f) => within(f, target.folder) && problems.some((p) => p.includes(f) || p.includes(f.split("/").pop()!))));
  return (named.length ? named : owners).sort((a, b) => order.get(a)! - order.get(b)!);
}

const list = (items: string[]) => items.map((i) => `- ${i}`).join("\n");
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function briefText(brief: PlanBrief | undefined): string {
  if (!brief) return "The plan has no product brief: judge against the goal and what a careful person would expect of a first version.";
  return [
    ...(brief.vision ? [`Vision: ${brief.vision}`] : []),
    ...(brief.ambition ? [`Ambition in the person's own words: ${brief.ambition.words.map((w) => `"${w}"`).join("; ")}. The level to reach: ${brief.ambition.level}.`] : []),
    ...(brief.quality.length ? [`Quality bar:\n${list(brief.quality)}`] : []),
    ...(brief.notAsked.length ? [`Not asked for (do not ask for these; their absence is not a problem):\n${list(brief.notAsked)}`] : []),
  ].join("\n");
}

// The request to the reviewer that looks at the pictures. The answer uses the ordinary review form (prompts.ts
// parseReview), so an approval and findings are read the same way as every other review.
export function visualReviewParts(input: {
  plan: Pick<Plan, "goal" | "brief" | "request">;
  target: VisualTarget;
  shots: { name: string }[];
  consoleErrors: string[];
  failedRequests: string[];
  round: number;
  earlier: string[];
  // What the interaction probe measured (capture.ts), as data; probeFacts words it for the reviewer.
  probe?: InteractionProbe | null;
}): PromptParts {
  const { plan, target, shots, consoleErrors, failedRequests, round, earlier } = input;
  const specs = new Map([DESKTOP, PHONE, LATER].map((s) => [s.name, s]));
  const stable = [
    "You are the visual reviewer in an AI team in the app Orqestra. The team has finished a product; the app opened it in a",
    "locked preview window and took the pictures attached to this message. Look at the finished product the way the person",
    "who asked for it will, and judge it against their goal and the product brief below.",
    "",
    "You have no tools: you cannot open files, click or run anything. Judge only from the pictures and what this message says.",
    "List only concrete problems the team can fix by changing the product's files, each saying what is wrong, where it is",
    "seen (which picture, which part of the screen) and what it should be instead: broken or overlapping layout, text that",
    "is cut off or unreadable, an empty or blank area where content belongs, missing styling, an error shown on the page,",
    "something the goal or the quality bar asks for that is plainly missing, and errors from the page below. Do not ask for",
    "features the goal does not ask for or the brief lists as not asked for, and do not list matters of taste. Approve a",
    "product that is good enough for a first version. Problems the pictures cannot show (how a control reacts to a click)",
    "are not yours to guess. End with exactly:",
    '<orqestra-review>{"approved": true, "problems": []}</orqestra-review>',
    '(or {"approved": false, "problems": ["...", "..."]} with at most 8 problems).',
  ];
  // The person asked for more than a first version (plan.ts PlanAmbition): how it looks against their own words is scored,
  // and falling short of them is a finding, not taste. Without an ambition the bar above stays as it was.
  const rubric = rubricText(plan.brief, "each quality item of the brief and each quote of the person's ambition that the pictures can show");
  if (rubric) {
    const at = stable.findIndex((line) => line.startsWith("features the goal does not ask for"));
    if (at >= 0 && stable[at + 1]?.startsWith("product that is good enough for a first version.")) stable.splice(at, 2, "features the goal does not ask for or the brief lists as not asked for, and do not list matters of taste other than",
      "the ambition the rubric below scores. Problems the pictures cannot show (how a control reacts to a click)");
    stable.push(rubric);
  }
  const text = [
    `The person's goal: ${plan.goal}`,
    ...(plan.request ? [requestText(plan.request)!] : []),
    `Product brief:\n${briefText(plan.brief)}`,
    `The product: ${target.name} (${target.kind === "document" ? `the document ${target.entry}, shown as a page` : `the web page ${target.entry}`}).`,
    `The pictures, in order:\n${list(shots.map((s, i) => `Picture ${i + 1}: ${specs.get(s.name.replace(/\.(jpe?g|png)$/i, ""))?.what ?? s.name}`))}`,
    consoleErrors.length ? `Errors the page wrote to its console:\n${list(consoleErrors.slice(0, 12).map((e) => clip(e, 300)))}` : "The page wrote no errors to its console.",
    failedRequests.length ? `Files or addresses the page asked for that failed or were blocked (the preview allows only the product's own files, no internet):\n${list(failedRequests.slice(0, 12).map((e) => clip(e, 300)))}` : "Every file the page asked for loaded.",
    ...(round > 0 && earlier.length ? [`This is look ${round + 1}: the team changed the product after these earlier findings. Check that each is fixed:\n${list(earlier)}`] : []),
    "Give your review now, in the form above.",
  ];
  return { stable: stable.join("\n"), text: text.join("\n\n") };
}

// What the authors are told: the findings with where they came from, so the fix is aimed at what the person will see.
export function visualFindings(reviewer: string, target: VisualTarget, problems: string[]): string[] {
  return [
    `${reviewer} looked at the finished product ${target.name} in the app's preview (desktop and phone pictures) and found problems to fix:`,
    ...problems.map((p) => `- ${p}`),
    "Fix them in your files so the product looks and works as described; keep the rest as it is.",
  ];
}

const pct = (share: number) => `${Math.round(share * 100)}%`;

// What the app did and measured while it showed the product, in plain words for the reviewer (data, not a verdict): how it
// was started, and the interaction probe. null when there is nothing to add (a plain page without a probe).
export function probeFacts(target: VisualTarget, result: Pick<CaptureResult, "probe">): string | null {
  const lines: string[] = [];
  if (target.kind === "app") lines.push(`The app started this product in its locked sandbox with npm run ${target.script ?? "start"} (${target.how ?? "its package.json script"}) and showed it from there.`);
  else if (target.root) lines.push(`The app showed the built files in ${target.root} (${target.how ?? "its build output"}).`);
  const p = result.probe;
  if (p) {
    const facts = [
      p.blank === null ? null : p.blank ? "After loading, the page was one flat colour: nothing was drawn." : "After loading, the page showed content (not one flat colour).",
      p.canvas ? `It has a canvas${p.fps !== null ? `, animating at about ${Math.round(p.fps)} frames per second` : ""}.` : null,
      p.actions.length ? `Then the app ${p.actions.join(", ")}.` : null,
      p.changedWithoutInput !== null ? `Without input, ${pct(p.changedWithoutInput)} of the sampled pixels changed between two frames; after the input, ${p.changedAfterInput === null ? "unknown" : pct(p.changedAfterInput)}.` : null,
      p.respondsToInput === null ? "Whether it reacts to input could not be told from the frames." : p.respondsToInput ? "The frames changed after the input: it reacts to keys or the click." : "The frames did not change after the input: it may not react to keys or the click (approximate: it may wait for other input).",
      p.frames.length ? `Pictures taken during the input: ${p.frames.join(", ")}.` : null,
      p.errorsAfterInput.length ? `Errors after the input:\n${list(p.errorsAfterInput.slice(0, 8).map((e) => clip(e, 300)))}` : null,
    ].filter((x): x is string => Boolean(x));
    lines.push(`What the app measured while it used the product (approximate):\n${list(facts)}`);
  }
  return lines.length ? lines.join("\n") : null;
}

// The reviewer's request with the probe's facts put before its last paragraph (the request to answer), so the facts are
// read with the rest of what the app saw, however the request's own text is worded.
export function withProbeFacts(parts: PromptParts, facts: string | null): PromptParts {
  if (!facts) return parts;
  const paragraphs = parts.text.split("\n\n");
  const last = paragraphs.length > 1 ? paragraphs.pop()! : null;
  return { ...parts, text: [...paragraphs, facts, ...(last !== null ? [last] : [])].join("\n\n") };
}

// What the authors are told when their app did not install or start in the sandbox: fix that before it can be looked at.
export function startFindings(target: VisualTarget, why: string): string[] {
  return [
    `The app tried to start the finished product ${target.name} in its locked sandbox (npm run ${target.script ?? "start"}) to look at it, and it did not start:`,
    `- ${clip(why, 1500)}`,
    "Fix the product so it installs and starts with that script: it must listen on process.env.PORT (3000) and host 0.0.0.0, and orqestra.json and package.json must agree on how it runs.",
  ];
}

// How a product's visual check ended, for the run's summary and the run card.
export type VisualState = "checking" | "fixing" | "approved" | "reported" | "skipped";
export interface VisualOutcome { id: string; name: string; state: VisualState; rounds: number; fixed: number; problems: string[]; note?: string }

export function visualSummary(outcomes: VisualOutcome[]): string[] {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return outcomes.flatMap((o) => {
    if (o.state === "approved") return [o.fixed ? `Looked at the finished product ${o.name}: ${plural(o.fixed, "problem")} fixed, then approved` : `Checked ${o.name} visually: approved`];
    if (o.state === "reported") return [`Checked ${o.name} visually after ${plural(o.rounds, "round")} of fixes; ${plural(o.problems.length, "problem")} remain${o.problems.length === 1 ? "s" : ""}: ${o.problems.slice(0, 3).map((p) => clip(p, 160)).join("; ")}`];
    if (o.state === "skipped") return [`Not checked visually (${o.name}): ${o.note ?? "no reason given"}`];
    if (o.state === "fixing") return [`${plural(o.problems.length, "problem")} the visual check of ${o.name} found ${o.problems.length === 1 ? "waits" : "wait"} for a fix`];
    return [];
  });
}
