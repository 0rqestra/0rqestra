// The product suite's standalone arms: Claude Code alone (`claude -p`, stream-json) and Codex alone (`codex exec
// --json`), each in a clean folder that holds only PROMPT.md, with the same prompt on stdin, the same time cap and no
// person to answer. The Orqestra arms run through run-orqestra.mjs (bench.ts from the Manager). Every arm's binary can
// be replaced (bins) so the tests run fake CLIs; a real CLI runs only when the caller says so (real: true).
import path from "node:path";
import fs from "node:fs";
import { estimateCost, redact, runCapped, subscriptionEnv, watchFirstFile } from "./common.mjs";
import { claudeArgs, parseClaudeStream, summarizeTokens } from "../run-claude-code.mjs";

export const REAL_ARMS_REFUSAL = "Real arms use your Claude and ChatGPT subscriptions. Run them only with --real (see KORNING.md; Philip approves every real round).";
const PROMPT_FILES = ["PROMPT.md"];

// Claude Code alone: the first benchmark's headless flags (run-claude-code.mjs claudeArgs), plus the level.
export function claudeArmArgs({ model, effort = null, costCapUsd = null }) {
  return [...claudeArgs({ model, costCapUsd }), ...(effort ? ["--effort", effort] : [])];
}

// Codex alone: exec with JSON events, the model and level, its own workspace-write sandbox in the run folder, no
// approvals (nobody answers), the prompt on stdin ("-"). network: whether the sandbox may reach the network, for npm
// installs (on by default, as a person building a product would allow; recorded in the run and the report).
export function codexArmArgs({ model, effort = null, dir, network = true }) {
  return [
    "exec", "--json", "-m", model,
    ...(effort ? ["-c", `model_reasoning_effort=${effort}`] : []),
    "-c", "approval_policy=never",
    ...(network ? ["-c", "sandbox_workspace_write.network_access=true"] : []),
    "--sandbox", "workspace-write", "--skip-git-repo-check", "-C", dir, "-",
  ];
}

// Reads `codex exec --json` events: thread.started, turn.started, item.started/updated/completed (agent_message,
// reasoning, command_execution, file_change, ...), turn.completed with usage, turn.failed and error. Codex's
// input_tokens include the cached ones.
export function parseCodexEvents(lines) {
  const s = { threadId: null, turns: 0, items: {}, commands: 0, fileChanges: 0, firstWriteMs: null, usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, sawUsage: false, errors: [], lastMessage: null, limit: null, completed: false };
  for (const { line, ms } of lines) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "thread.started") s.threadId = e.thread_id ?? null;
    if (e.type === "turn.completed") {
      s.turns += 1; s.completed = true;
      const u = e.usage ?? {};
      s.usage.inputTokens += u.input_tokens ?? 0; s.usage.cachedInputTokens += u.cached_input_tokens ?? 0; s.usage.outputTokens += u.output_tokens ?? 0;
      s.sawUsage ||= Boolean(e.usage);
    }
    if (e.type === "item.completed" && e.item) {
      const t = e.item.type ?? e.item.item_type ?? "item";
      s.items[t] = (s.items[t] ?? 0) + 1;
      if (t === "command_execution") s.commands += 1;
      if (t === "file_change") { s.fileChanges += 1; if (s.firstWriteMs === null) s.firstWriteMs = ms ?? null; }
      if (t === "agent_message" && typeof e.item.text === "string") s.lastMessage = e.item.text.slice(-1500);
    }
    const message = e.type === "error" ? e.message : e.type === "turn.failed" ? e.error?.message : null;
    if (typeof message === "string") {
      s.errors.push(redact(message).slice(0, 500));
      if (/usage limit|rate limit|hit your limit/i.test(message)) s.limit ??= { tool: "codex", window: null, resetsAt: null };
      if (e.type === "turn.failed") s.completed = false;
    }
  }
  return s;
}

// Codex's tokens as the report prices them: uncached input, cached input, output.
export const codexUsage = (u) => ({ inputTokens: Math.max(0, u.inputTokens - u.cachedInputTokens), cachedInputTokens: u.cachedInputTokens, cacheWriteTokens: 0, outputTokens: u.outputTokens });

function checkReal(bin, real) {
  if (!bin && !real) throw new Error(REAL_ARMS_REFUSAL);
}

// One standalone run in appDir. bin: { cmd, args } put before the arm's own arguments (a fake CLI in tests); absent,
// the real `claude` or `codex` runs, only with real: true.
export async function runStandalone({ arm, spec, appDir, logDir, prompt, timeCapMs, tokenCap = null, bin = null, real = false }) {
  checkReal(bin, real);
  fs.mkdirSync(logDir, { recursive: true });
  const events = fs.createWriteStream(path.join(logDir, "events.jsonl"));
  const stderr = fs.createWriteStream(path.join(logDir, "stderr.log"));
  const lines = [];
  const args = spec.kind === "claude" ? claudeArmArgs(spec) : codexArmArgs({ ...spec, dir: appDir, network: spec.network !== false });
  const cmd = bin?.cmd ?? spec.kind;
  let tokens = 0;
  const watch = watchFirstFile(appDir, PROMPT_FILES);
  const run = await runCapped(cmd, [...(bin?.args ?? []), ...args], {
    cwd: appDir, env: { ...subscriptionEnv(), ...(bin?.env ?? {}) }, timeCapMs, input: prompt, shell: !bin && process.platform === "win32",
    onStderr: (t) => stderr.write(redact(t)),
    onLine: (line, ms) => {
      events.write(`${JSON.stringify({ ms, line: redact(line) })}\n`);
      lines.push({ line, ms });
      try {
        const e = JSON.parse(line);
        if (spec.kind === "codex" && e.type === "turn.completed" && e.usage) tokens += (e.usage.input_tokens ?? 0) - (e.usage.cached_input_tokens ?? 0) + (e.usage.output_tokens ?? 0);
        if (spec.kind === "claude" && e.type === "assistant" && e.message?.usage) { const u = e.message.usage; tokens += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0); }
        if (e.type === "rate_limit_event" && e.rate_limit_info?.status === "rejected") return "limit";
      } catch { /* not JSON */ }
      return tokenCap && tokens > tokenCap ? "tokens" : null;
    },
  });
  const firstFileMs = watch.stop();
  await new Promise((r) => events.end(r));
  await new Promise((r) => stderr.end(r));
  const base = { arm, kind: spec.kind, exitCode: run.code, wallMs: run.ms, firstFileMs, model: spec.model, effort: spec.effort ?? null };
  if (spec.kind === "claude") {
    const s = parseClaudeStream(lines);
    const usage = summarizeTokens(s.usage);
    const capped = run.cappedBy === "limit" ? null : run.cappedBy ?? (s.subtype === "error_max_budget_usd" ? "cost" : null);
    const status = s.limit || run.cappedBy === "limit" ? "limit" : capped ? "capped" : !s.sawResult ? "crashed" : s.isError ? "failed" : "completed";
    return {
      ...base, status, cappedBy: capped, limit: s.limit ?? (run.cappedBy === "limit" ? { tool: "claude" } : null), model: s.model ?? spec.model, cliVersion: s.version,
      turns: s.turns, toolUses: s.toolUses, subagents: s.subagents, firstWriteMs: s.firstWriteMs,
      usage, costReportedUsd: s.costUsd, costEstimatedUsd: usage ? estimateCost(s.model ?? spec.model, usage) : null,
      questions: s.questions, permissionDenials: s.permissionDenials, resultText: s.resultText ? redact(s.resultText) : null,
    };
  }
  const s = parseCodexEvents(lines);
  const usage = s.sawUsage ? codexUsage(s.usage) : null;
  const capped = run.cappedBy && run.cappedBy !== "limit" ? run.cappedBy : null;
  const status = s.limit ? "limit" : capped ? "capped" : s.completed && run.code === 0 ? "completed" : lines.length ? "failed" : "crashed";
  return {
    ...base, status, cappedBy: capped, limit: s.limit, turns: s.turns, items: s.items, commands: s.commands, fileChanges: s.fileChanges, firstWriteMs: s.firstWriteMs,
    usage, costReportedUsd: null, costEstimatedUsd: usage ? estimateCost(spec.model, usage) : null, errors: s.errors, resultText: s.lastMessage ? redact(s.lastMessage) : null,
    network: spec.network !== false,
  };
}
