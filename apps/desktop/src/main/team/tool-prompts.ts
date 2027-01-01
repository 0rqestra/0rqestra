import { contractText } from "./dependencies";
import { attachmentHeader, handoffText, type ResolvedHandoff } from "./handoff";
import type { Plan, PlanTask } from "./plan";
import { briefText, instructionsText, skillsText, type AgentRef, type LoadedSkill, type PromptParts } from "./prompts";
import { APP_RULES, DOCUMENT_RULES, VERIFY_RULES } from "../providers/history";

// Tool mode (tool-workspace.ts): what a team agent with tools is asked. It works in its own copy of the project with
// file tools and a terminal, so it gets no answer format for files (no <orqestra-file> or SEARCH/REPLACE blocks): the
// app reads what it changed from the copy. It reuses the handoff, the product brief and the agent's own instructions
// from the text prompts (prompts.ts), so both modes ask for the same work.

const list = (items: string[]) => items.map((i) => `- ${i}`).join("\n");

export const TOOL_WORK = [
  "You work in a copy of the project with tools: your working directory is that copy. Read and edit its files, and run",
  "commands in a terminal there. Build, run, test and look at your work (start it, read its output and console errors), and",
  "iterate until it meets every acceptance criterion. You may install established libraries and build tools (for example",
  "with npm) inside this copy: list them in the project's own manifest (package.json) and keep the commands that build and",
  "start the product in its scripts. Keep to your area: change only the files this task delivers (listed below); the app",
  "applies only those and discards any other change, and it never deletes files. One exception: to add a library, change",
  "package.json and its lockfile even when they are not yours; the app merges what you add (dependencies, devDependencies,",
  "scripts) into the project's own, keeps the project's value where you changed an existing one, and says so. Do not push, open pull requests, create",
  "repositories or touch credentials, keys or sign-ins, and never write secrets into files. End with one paragraph: what",
  "you did and what you verified (the commands you ran and their results), and anything that still does not work.",
].join("\n");

// The lead builder (work-mode.ts): one developer responsible for the whole product, in one copy kept from task to task.
export const TOOL_LEAD = [
  "You are the lead developer of this product: you are responsible for all of it working together as the person asked.",
  "Your copy is kept from task to task, with your earlier work and installed packages, and you may continue your earlier",
  "conversation. Besides this task's files you may change any file an earlier task wrote, and add new files that no other",
  "task delivers (name them in your summary). Keep the product runnable after every task: build it, start it and check it.",
].join("\n");
export const TOOL_SPECIALIST = "A lead developer built the product's skeleton first (its structure, contracts, entry point and run command): your copy has it. Build your area on it, follow its contracts and run command, and keep the product starting.";

// The web preview rule for an agent with tools (the text prompts' WEB_RULES say "no build step", which only holds for an
// agent that cannot install or build anything).
export const TOOL_WEB_RULES = [
  "A web page or web app is previewed in the app: give it an index.html (in its own folder when the project has several",
  "products) with relative links. At run time it cannot load anything from the internet (no CDNs, web fonts or APIs):",
  "install the libraries it uses and make sure the files it loads are in the project. If it needs a build step, add it as",
  "the \"build\" script in package.json, run it, and say so in your summary.",
].join("\n");

const isWeb = (task: PlanTask) => task.deliverables.some((d) => /\.(html?|css|[cm]?[jt]sx?)$/i.test(d));
const isApp = (task: PlanTask) => task.deliverables.some((d) => /(^|\/)package\.json$/i.test(d));
const isDocument = (task: PlanTask) => task.deliverables.some((d) => /\.md$/i.test(d));
const isChecksFile = (task: PlanTask) => task.deliverables.some((d) => /(^|\/)orqestra\.verify\.json$/i.test(d));

// The end of the answer: the summary paragraph, then (when other tasks build on this one) the brief the runner reads for
// their findings and decisions.
function endFormat(dependents: { id: string; title: string }[]): string {
  return dependents.length
    ? `After your summary paragraph, add a brief for the tasks that use your result (${dependents.map((d) => `${d.id} (${d.title})`).join(", ")}), tagging each finding with the ids it matters for, or "all": <orqestra-brief>{"summary": "...", "decisions": [], "findings": [{"title": "...", "detail": "...", "for": ["t2"]}], "verified": [], "unresolved": []}</orqestra-brief>`
    : 'After your summary paragraph you may add: <orqestra-brief>{"summary": "...", "verified": ["commands you ran and passed"], "unresolved": []}</orqestra-brief>';
}

// inCopy: whether a referenced file is in the agent's copy (it reads it there) or only in the prompt (a Workspace Library
// file, a granted folder): only those are given whole here.
// role: "lead" for the lead builder's tasks, "specialist" for a task that builds on the lead's skeleton (work-mode.ts).
export function toolWorkerPromptParts(plan: Plan, task: PlanTask, agent: AgentRef, resolved: ResolvedHandoff, problems: string[], skills: LoadedSkill[], inCopy: (path: string) => boolean, files: string[] = [], role?: "lead" | "specialist"): PromptParts {
  const stable = [
    `You are the ${agent.role} in an AI team in the app Orqestra. You do one task.`,
    ...instructionsText(agent),
    "Deliver the actual requested work, not a promise or a description. Respect the shared goal and all acceptance criteria.",
    "Reuse verified predecessor results; if they disagree or are incomplete, say so in your summary instead of guessing.",
    TOOL_WORK,
    ...(role === "lead" ? [TOOL_LEAD] : []),
    `Project goal: ${plan.goal}`,
    // The person's own words with the brief (G9), as the text prompts have them (prompts.ts workerPromptParts).
    ...(briefText(plan.brief, false, plan.request) ? [briefText(plan.brief, false, plan.request)!] : []),
    ...(plan.contracts?.length ? [contractText(plan.contracts)] : []),
  ];
  const shared = (resolved.shared ?? []).map((d) => d.path);
  const refs = resolved.attachments.filter((a) => !shared.some((s) => s.toLowerCase() === a.path.toLowerCase()));
  const local = refs.filter((a) => inCopy(a.path));
  const given = refs.filter((a) => !inCopy(a.path));
  const parts = [
    `Your name in the team: ${agent.name}.`,
    ...(role === "specialist" ? [TOOL_SPECIALIST] : []),
    task.open
      ? `The request (from the user, directly to you): ${task.goal}\nChange the files the request needs and nothing else; if it is only a question, answer it and change nothing.${files.length ? `\nFiles in the project: ${files.slice(0, 200).join(", ")}.` : ""}`
      : handoffText(plan, task, resolved),
    ...(skills.length ? [skillsText(skills)] : []),
    ...(shared.length ? [`Project documents every task works from (read them in your copy): ${shared.join(", ")}.`] : []),
    ...(local.length ? [`Read these files in your copy before you start:\n${list(local.map((a) => `${a.path}${a.why ? ` (${a.why})` : ""}`))}`] : []),
    ...(given.length ? [given.map((a) => `${attachmentHeader(a)}\n${a.content}`).join("\n\n")] : []),
    ...(problems.length ? [`Your previous attempt was not approved. Your last version is in your copy; fix these problems there:\n${list(problems)}`] : []),
    [...(isWeb(task) ? [TOOL_WEB_RULES] : []), ...(isApp(task) || task.open ? [APP_RULES] : []), ...(isDocument(task) ? [DOCUMENT_RULES] : []), ...(isChecksFile(task) ? [VERIFY_RULES] : []), task.open ? 'End with one or two sentences for the user about what you did, in the language of the request.' : endFormat(resolved.dependents)].join("\n"),
  ];
  return { stable: stable.join("\n\n"), text: parts.join("\n\n") };
}

// A reviewer with tools gets the review prompt of the text mode (prompts.ts reviewPromptParts), with its "no tools"
// sentence replaced: it has its own copy of the project with the change applied, runs the product, and its changes there
// are thrown away. If that sentence changes, the note is added instead, so a reviewer is never told both.
export const NO_TOOLS_REVIEW = "You have no tools: you cannot open files or run commands, so do not try. Judge only from this message.";
export const TOOL_REVIEW = [
  "You have tools: your working directory is a copy of the project with this change applied. Read the files, run its tests and",
  "build, and start the product to see that it works; judge from what you ran, not only from the diff. Anything you change in",
  "the copy is thrown away, so do not fix the work yourself: list what the author must fix. Do not push, open pull requests or",
  "touch credentials. Say in your problems which command showed each failure.",
].join("\n");

export function toolReviewParts(parts: PromptParts): PromptParts {
  if (parts.stable.includes(NO_TOOLS_REVIEW)) return { stable: parts.stable.replace(NO_TOOLS_REVIEW, TOOL_REVIEW), text: parts.text };
  if (parts.text.includes(NO_TOOLS_REVIEW)) return { stable: parts.stable, text: parts.text.replace(NO_TOOLS_REVIEW, TOOL_REVIEW) };
  return { stable: parts.stable, text: `${parts.text}\n\nIn this review: ${TOOL_REVIEW}` };
}

// What the reviewers are told about how the author worked, in place of "No code was run" (runner.ts).
export const TOOL_CHECKS_NOTE = "The author worked with tools in its own copy of the project: commands and results in its summary are its own runs, not the app's. You have a copy with this change applied: run them yourself.";

// The task's reply from a tool run: its closing text without the step lines the adapter writes while it works
// ("› Ran `npm test`") and without the brief block, at most a few paragraphs.
export function toolSummary(text: string, max = 4000): string {
  const plain = text.replace(/<orqestra-brief>[\s\S]*?<\/orqestra-brief>/g, "").split(/\r?\n/).filter((line) => !/^\s*› /.test(line)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

// What was left out of a tool delivery, for the task's notes and the next attempt.
export function refusedText(refused: { path: string; why: string }[]): string | null {
  if (!refused.length) return null;
  const shown = refused.slice(0, 12).map((r) => `${r.path} (${r.why})`);
  return `Not applied from your copy: ${shown.join(", ")}${refused.length > 12 ? ` and ${refused.length - 12} more` : ""}. Change only this task's files.`;
}
