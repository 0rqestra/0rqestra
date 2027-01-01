// The real judges (only through createJudges with --real-judges): Claude through `claude -p` (it reads the blind
// pictures with its Read tool, nothing else allowed) and GPT through `codex exec` (pictures attached with -i, a
// read-only sandbox). Both get the blind folder as their working folder and answer with one JSON object.
import path from "node:path";
import { runCapped, subscriptionEnv } from "../lib/common.mjs";

const TIMEOUT_MS = 10 * 60_000;

export function comparePrompt({ prompt, kind, a, b }) {
  const list = (side, label) => [
    side.images?.length ? `Pictures of product ${label} (in time order: screenshots after loading, after input, then a short frame sequence): ${side.images.map((f) => path.basename(f)).join(", ")}.` : `Product ${label} has no pictures.`,
    side.text ? `Text from product ${label}:\n<<<\n${side.text.slice(0, 30_000)}\n>>>` : "",
  ].filter(Boolean).join("\n");
  return [
    "You are a strict, impartial judge in a blind comparison of two products built from the same request by different AI systems. You do not know which system made which.",
    `The person's request (verbatim):\n<<<\n${prompt}\n>>>`,
    `Kind of product: ${kind}.`,
    list(a, "A"), list(b, "B"),
    "Judge which product better fulfils the request as the person would experience it: how well it works, how complete it is against every part of the request, visual quality and polish, and the overall experience. Ignore which product is listed first. Blank, broken or error screens count heavily against a product.",
    'Answer with only this JSON: {"winner": "A" | "B" | "tie", "reason": "<one or two sentences>"}',
  ].join("\n\n");
}

export function requirementsPrompt({ prompt, kind, requirements, evidence }) {
  return [
    "You are a strict judge checking a product built by an AI system against the person's request. Judge only from the evidence given.",
    `The request (verbatim):\n<<<\n${prompt}\n>>>`,
    `Kind of product: ${kind}.`,
    `Facts measured by the harness: ${JSON.stringify(evidence.facts ?? {})}`,
    evidence.images?.length ? `Pictures: ${evidence.images.map((f) => path.basename(f)).join(", ")}.` : "",
    evidence.text ? `Text from the product (files and their contents, shortened):\n<<<\n${evidence.text.slice(0, 40_000)}\n>>>` : "",
    `Score every requirement clause 0 (missing), 1 (partly there) or 2 (clearly fulfilled), with the evidence you used:\n${requirements.map((r) => `- ${r.id}: ${r.text}`).join("\n")}`,
    "Also list features the product added that the request did not ask for (scope creep), shortly.",
    'Answer with only this JSON: {"scores": [{"id": "<id>", "score": 0 | 1 | 2, "evidence": "<short>"}], "extras": ["<feature>"]}',
  ].filter(Boolean).join("\n\n");
}

// The first JSON object in a judge's answer (it may be wrapped in a code fence or text).
export function parseJudgeJson(text) {
  const s = String(text ?? "");
  const start = s.indexOf("{");
  for (let end = s.lastIndexOf("}"); start >= 0 && end > start; end = s.lastIndexOf("}", end - 1)) {
    try { return JSON.parse(s.slice(start, end + 1)); } catch { /* shorter */ }
  }
  return null;
}

export function checkCompare(v) {
  return v && ["A", "B", "tie"].includes(v.winner) ? { winner: v.winner, reason: String(v.reason ?? "").slice(0, 500) } : { winner: null, reason: "The judge gave no valid verdict." };
}
export function checkRequirements(v, requirements) {
  const by = new Map((Array.isArray(v?.scores) ? v.scores : []).map((s) => [s?.id, s]));
  return {
    scores: requirements.map((r) => { const s = by.get(r.id); const score = [0, 1, 2].includes(s?.score) ? s.score : null; return { id: r.id, score, evidence: String(s?.evidence ?? "").slice(0, 300) }; }),
    extras: (Array.isArray(v?.extras) ? v.extras : []).map((x) => String(x).slice(0, 160)).slice(0, 20),
  };
}

// Runs a CLI with the prompt on stdin and returns its stdout lines.
async function defaultExec(cmd, args, { cwd, input }) {
  const lines = [];
  const r = await runCapped(cmd, args, { cwd, env: subscriptionEnv(), timeCapMs: TIMEOUT_MS, input, shell: process.platform === "win32", onLine: (l) => { lines.push(l); } });
  return { code: r.code, lines, timedOut: r.timedOut };
}

export function claudeJudge({ model = "claude-opus-5-5" } = {}, exec = null) {
  const run = exec ?? defaultExec;
  const ask = async (text, workDir) => {
    const args = ["-p", "--model", model, "--output-format", "json", "--permission-mode", "default", "--allowedTools", "Read", "--permission-prompts", "none", "--safe-mode", "--strict-mcp-config", "--no-session-persistence"];
    const r = await run("claude", args, { cwd: workDir, input: `${text}\n\nThe pictures are files in the current folder: open each with the Read tool before you judge.` });
    const out = parseJudgeJson(r.lines.join("\n"));
    return { answer: parseJudgeJson(out?.result ?? ""), costUsd: typeof out?.total_cost_usd === "number" ? out.total_cost_usd : null };
  };
  return {
    name: `claude:${model}`, mock: false,
    async compare(o) { const { answer, costUsd } = await ask(comparePrompt(o), o.workDir); return { ...checkCompare(answer), costUsd }; },
    async requirements(o) { const { answer, costUsd } = await ask(requirementsPrompt(o), o.workDir); return { ...checkRequirements(answer, o.requirements), costUsd }; },
  };
}

export function gptJudge({ model = "gpt-6.3-astra" } = {}, exec = null) {
  const run = exec ?? defaultExec;
  const ask = async (text, workDir, images) => {
    const args = ["exec", "--json", "-m", model, "--sandbox", "read-only", "--skip-git-repo-check", "-C", workDir, ...images.flatMap((f) => ["-i", f]), "-"];
    const r = await run("codex", args, { cwd: workDir, input: text });
    let message = null, usage = null;
    for (const l of r.lines) {
      try { const e = JSON.parse(l); if (e.type === "item.completed" && e.item?.type === "agent_message") message = e.item.text; if (e.type === "turn.completed") usage = e.usage ?? null; } catch { /* not JSON */ }
    }
    return { answer: parseJudgeJson(message ?? ""), usage };
  };
  return {
    name: `gpt:${model}`, mock: false,
    async compare(o) { const { answer, usage } = await ask(comparePrompt(o), o.workDir, [...(o.a.images ?? []), ...(o.b.images ?? [])]); return { ...checkCompare(answer), usage }; },
    async requirements(o) { const { answer, usage } = await ask(requirementsPrompt(o), o.workDir, o.evidence.images ?? []); return { ...checkRequirements(answer, o.requirements), usage }; },
  };
}
