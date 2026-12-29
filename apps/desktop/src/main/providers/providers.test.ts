import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_EFFORTS, ClaudeCodeAdapter, claudeArgs, isClaudeSubscription, stepPiece, workStep } from "./claude-code.js";

describe("working directly", () => {
  it("turns each step into one short line, with the path inside the folder", () => {
    expect(workStep("Edit", { file_path: "/repo/src/app.ts" }, "/repo")).toBe("› Edited `src/app.ts`");
    expect(workStep("Read", { file_path: "src/a.ts" }, "/repo")).toBe("› Read `src/a.ts`");
    expect(workStep("Grep", { pattern: "useState" }, "/repo")).toBe("› Searched for `useState`");
    expect(workStep("Write", { file_path: "/elsewhere/x.md" }, "/repo")).toBe("› Wrote `x.md`");
    expect(workStep(undefined, {}, "/repo")).toBeNull();
    // A command with Markdown characters stays as written, and each step is its own paragraph.
    expect(workStep("Bash", { command: "ls *.md | grep `x`" }, "/repo")).toBe("› Ran `ls *.md | grep 'x'`");
    expect(stepPiece("", "› A")).toBe("› A\n\n");
    expect(stepPiece("› A\n\n", "› B")).toBe("› B\n\n");
    expect(stepPiece("Text", "› B")).toBe("\n\n› B\n\n");
    expect(workStep("Bash", { command: "npm   test" }, "/repo")).toBe("› Ran `npm test`");
    expect(workStep("mcp__claude-in-chrome__navigate", { url: "https://chalmers.instructure.com/courses/7" }, "/repo")).toBe("› Opened `https://chalmers.instructure.com/courses/7`");
    expect(workStep("mcp__claude-in-chrome__read_page", {}, "/repo")).toBe("› Browsed `read page`");
  });
});
import { CodexAdapter } from "./codex.js";
import { buildPrompt, MAX_HISTORY_CHARS } from "./history.js";
import { findBinary, providerEnv, SAFE_ARG } from "./process.js";
import type { ChatEvent, ChatHandle, ChatRequest } from "./types.js";

const fixtures = path.join(__dirname, "test-fixtures");
const node = { path: process.execPath, viaCmd: false };
let dir: string;
let logFile: string;
// The tools' working directory. On Windows a folder cannot be removed while a process that has just
// answered is still closing inside it, so this one is shared and removed after all tests.
const cwdDir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-chat-cwd-"));
afterAll(() => {
  try {
    fs.rmSync(cwdDir, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
  } catch {
    // A leftover empty temporary folder is harmless.
  }
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-providers-"));
  logFile = path.join(dir, "log.json");
});
// On Windows a tool that has just answered can still be closing with this folder as its working
// directory for a moment, and the folder cannot be removed until it has gone. Node retries EPERM.
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));

const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  provider: "claude", model: null, effort: null, history: [], text: "Hej", cwd: cwdDir, ...over,
});

const env = (extra: Record<string, string>) => ({
  ...process.env, FAKE_LOG: logFile, ANTHROPIC_API_KEY: "sk-ant-should-not-pass", OPENAI_API_KEY: "sk-should-not-pass", ...extra,
});

async function collect(handle: ChatHandle, onEvent?: (event: ChatEvent) => void): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for await (const event of handle.events) {
    events.push(event);
    onEvent?.(event);
  }
  return events;
}

const claude = (extra: Record<string, string>, more: Partial<ConstructorParameters<typeof ClaudeCodeAdapter>[0]> = {}) =>
  new ClaudeCodeAdapter({ find: () => node, prefixArgs: [path.join(fixtures, "fake-claude-chat.mjs")], env: env(extra), settingsDir: dir, ...more });
const codex = (extra: Record<string, string>, more: Partial<ConstructorParameters<typeof CodexAdapter>[0]> = {}) =>
  new CodexAdapter({ find: () => node, prefixArgs: [path.join(fixtures, "fake-codex-chat.mjs")], env: env(extra), ...more });
const readLog = () => JSON.parse(fs.readFileSync(logFile, "utf8"));
const deltas = (events: ChatEvent[]) => events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("");

describe("provider environment", () => {
  it("removes API keys and Electron variables, keeps the rest", () => {
    const out = providerEnv({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "x", OPENAI_API_KEY: "x", GEMINI_API_KEY: "x", CODEX_API_KEY: "x",
      CLAUDE_CODE_USE_BEDROCK: "1", ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--x", AWS_SECRET_ACCESS_KEY: "x", LANG: "sv_SE" });
    expect(out).toEqual({ PATH: "/bin", HOME: "/h", LANG: "sv_SE" });
  });

  it("removes them in any letter case (Windows ignores it) and every other way to bill an API account", () => {
    const out = providerEnv({ Path: "C:\\bin", anthropic_api_key: "x", Anthropic_Base_Url: "x", OpenAI_Api_Key: "x", CLAUDE_CODE_USE_ANTHROPIC_AWS: "1", CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: "1",
      CLAUDE_CODE_USE_MANTLE: "1", CLAUDE_CODE_USE_GATEWAY: "1", CLAUDE_CODE_USE_GATEWAY_AUTH: "1", CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: "3", CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR: "3", CLAUDE_CODE_API_BASE_URL: "x",
      CLAUDE_CODE_USE_POWERSHELL_TOOL: "1", CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x" });
    expect(out).toEqual({ Path: "C:\\bin", CLAUDE_CODE_USE_POWERSHELL_TOOL: "1", CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x" });
  });

  it("finds a tool on PATH, prefers an override, and accepts only safe cmd.exe arguments", () => {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "claude"), "");
    expect(findBinary("claude", { PATH: bin, HOME: dir }, "linux")).toEqual({ path: path.join(bin, "claude"), viaCmd: false, source: "path" });
    expect(findBinary("codex", { PATH: bin, HOME: dir }, "linux")).toBeNull();
    fs.writeFileSync(path.join(bin, "codex.cmd"), "");
    expect(findBinary("codex", { PATH: bin, USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir }, "win32")).toEqual({ path: path.join(bin, "codex.cmd"), viaCmd: true, source: "path" });
    expect(findBinary("codex", { PATH: "", ORQESTRA_CODEX_BIN: path.join(bin, "claude") }, "linux")?.path).toBe(path.join(bin, "claude"));
    for (const ok of ["--model", "mcp__*", "C:\\Users\\Sjöqvist\\AppData\\x.json", ""]) expect(SAFE_ARG.test(ok), ok).toBe(true);
    for (const bad of ["a&b", "%PATH%", "x|y", 'a"b', "^", "a!b", "<x>"]) expect(SAFE_ARG.test(bad), bad).toBe(false);
  });
});

describe("prompt", () => {
  it("includes recent turns oldest first and the new message last", () => {
    const prompt = buildPrompt([{ role: "user", text: "Q1" }, { role: "assistant", text: "A1" }], "Q2");
    expect(prompt.indexOf("User: Q1")).toBeLessThan(prompt.indexOf("Manager: A1"));
    expect(prompt.trim().endsWith("User: Q2")).toBe(true);
  });

  it("adds the team and the plan format only when the window sends a team", () => {
    expect(buildPrompt([], "hi")).not.toContain("<orqestra-plan>");
    // In a project, Chrome and direct work need approval for this specific message, not old persistent switches.
    const browserPrompt = buildPrompt([], "Hämta filerna från Canvas", []);
    expect(browserPrompt).toContain("Chrome access require an explicit Allow once approval for the individual message");
    expect(browserPrompt).toContain("do not ask for passwords");
    expect(browserPrompt).not.toContain("turn on those three switches");
    expect(buildPrompt([], "hi")).not.toContain("Allow once approval");
    const prompt = buildPrompt([], "build me an app", [{ name: "Code builder", role: "Builder", ready: true }, { name: "The architect", role: "Planner", ready: false }]);
    expect(prompt).toContain("<orqestra-plan>");
    expect(prompt).toContain("- Builder: Code builder (can work)");
    expect(prompt).toContain("Agents without a tool, which cannot work yet: The architect (Planner).");
  });

  it("hands planning to a working Planner instead of planning itself", () => {
    const withPlanner = buildPrompt([], "build", [{ name: "The architect", role: "Planner", ready: true }, { name: "Code builder", role: "Builder", ready: true }]);
    expect(withPlanner).toContain("<orqestra-plan-request>");
    expect(withPlanner).not.toContain("<orqestra-plan>\n");
    const demoPlanner = buildPrompt([], "build", [{ name: "The architect", role: "Planner", ready: false }, { name: "Code builder", role: "Builder", ready: true }]);
    expect(demoPlanner).toContain("<orqestra-plan>");
    expect(demoPlanner).not.toContain("<orqestra-plan-request>");
  });

  it("drops the oldest turns when the history is too long", () => {
    const long = "x".repeat(MAX_HISTORY_CHARS / 2);
    const prompt = buildPrompt([{ role: "user", text: `OLD ${long}` }, { role: "assistant", text: `MID ${long}` }, { role: "user", text: "NEW" }], "now");
    expect(prompt).not.toContain("OLD");
    expect(prompt).toContain("NEW");
  });
});

describe("Claude Code adapter", () => {
  it("uses the subscription check, the locked-down profile, and no API key", async () => {
    expect(isClaudeSubscription({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" })).toBe(true);
    expect(isClaudeSubscription({ loggedIn: true, authMethod: "apiKey", apiProvider: "firstParty" })).toBe(false);
    const args = claudeArgs("settings.json", "opus");
    for (const flag of ["--safe-mode", "--strict-mcp-config", "--no-session-persistence"]) expect(args).toContain(flag);
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--max-turns") + 1]).toBe("1");
    expect(args.slice(-2)).toEqual(["--model", "opus"]);
    expect(claudeArgs("s", "default")).not.toContain("--model");
    // Working directly: file tools only (no shell, web or sub-agents), edits accepted, many turns.
    const work = claudeArgs("s", null, true);
    expect(work[work.indexOf("--tools") + 1]).toBe("Read,Edit,Write,Glob,Grep");
    expect(work[work.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(work.slice(work.indexOf("--disallowedTools") + 1, work.indexOf("--disallowedTools") + 6)).toEqual(["Agent", "Bash", "WebFetch", "WebSearch", "mcp__*"]);
    expect(Number(work[work.indexOf("--max-turns") + 1])).toBeGreaterThan(1);
    // Commands on: the shell is added and allowed, but pushing, sudo, downloads and history rewrites stay denied.
    const cmd = claudeArgs("s", null, true, true);
    expect(cmd[cmd.indexOf("--tools") + 1]).toBe("Read,Edit,Write,Glob,Grep,Bash");
    expect(cmd[cmd.indexOf("--allowedTools") + 1]).toBe("Bash");
    // It may commit like a developer, but never push, open pull requests, rewrite history or publish a release:
    // GitHub goes through Orqestra's broker (github/agent-guard.ts).
    for (const rule of ["Bash(git push --force:*)", "Bash(git push -f:*)", "Bash(sudo:*)", "Bash(curl:*)", "Bash(git reset --hard:*)", "Bash(npm publish:*)", "Bash(gh release:*)", "Bash(gh workflow run:*)"]) expect(cmd).toContain(rule);
    for (const rule of ["Bash(git push:*)", "Bash(gh pr create:*)", "Bash(gh repo:*)", "Bash(git remote set-url:*)", "Read(~/.config/gh/**)"]) expect(cmd).toContain(rule);
    expect(cmd).not.toContain("Bash(gh:*)");
    expect(cmd.slice(cmd.indexOf("--disallowedTools"))).not.toContain("Bash");
    expect(work).not.toContain("--allowedTools");
    // Chrome on: Claude in Chrome is the only MCP server allowed, and Claude Code's own MCP link stays on.
    const web = claudeArgs("s", null, true, false, true);
    expect(web).toContain("--chrome");
    expect(web[web.indexOf("--allowedTools") + 1]).toBe("mcp__claude-in-chrome");
    expect(web).not.toContain("--strict-mcp-config");
    expect(web).not.toContain("mcp__*");
    expect(web).toContain("Bash");
    expect(web.slice(web.indexOf("--disallowedTools"))).toContain("Bash");
    expect(work).toContain("--strict-mcp-config");
  });

  it("streams a reply and reports usage", async () => {
    const events = await collect(claude({}).chat(request({ model: "sonnet", history: [{ role: "user", text: "earlier" }] })));
    expect(events[0]).toEqual({ type: "started", model: "claude-test-model" });
    expect(deltas(events)).toBe("Hej där!");
    expect(events.at(-1)).toEqual({ type: "completed", text: "Hej där!", usage: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 0 }, limits: [
      { label: "5-hour limit", usedPercent: 31, windowMinutes: 300, resetsAt: 1795050000 },
      { label: "7-day limit", usedPercent: 40, windowMinutes: 10080, resetsAt: 1795500000 },
    ] });
    const log = readLog();
    expect(log.apiKeyReached).toBe(false);
    expect(log.openaiKeyReached).toBe(false);
    expect(log.prompt).toContain("User: earlier");
    expect(log.args).toContain("sonnet");
  });

  it("puts a chat reply's fixed rules in Claude Code's cached system prompt and sends only the rest with the message", async () => {
    await collect(claude({}).chat(request({ history: [{ role: "user", text: "earlier" }], text: "Hej igen", memory: ["Answers in Swedish"] })));
    const log = readLog();
    const at = (log.args as string[]).indexOf("--append-system-prompt-file");
    expect(at).toBeGreaterThan(-1);
    expect(log.args).toContain("--exclude-dynamic-system-prompt-sections");
    const stable = fs.readFileSync((log.args as string[])[at + 1]!, "utf8");
    expect(stable).toContain("You are the Manager in Orqestra");
    // The message carries what changes: the conversation, the memory and the new message, not the rules again.
    expect(log.prompt).not.toContain("You are the Manager in Orqestra");
    expect(log.prompt).toContain("User: earlier");
    expect(log.prompt).toContain("Answers in Swedish");
    expect(log.prompt).toContain("User: Hej igen");
  });

  it("uses the final message when the tool sends no partial text", async () => {
    const events = await collect(claude({ FAKE_MODE: "no-deltas" }).chat(request()));
    expect(events.at(-1)).toMatchObject({ type: "completed", text: "Full answer" });
  });

  it("refuses to send anything without a subscription login", async () => {
    for (const [auth, reason] of [["apikey", "not_subscription"], ["signed-out", "not_signed_in"]] as const) {
      const events = await collect(claude({ FAKE_AUTH: auth }).chat(request()));
      expect(events).toEqual([expect.objectContaining({ type: "failed", reason })]);
      expect(fs.existsSync(logFile)).toBe(false);
    }
  });

  // The sign-in check is up to a minute old, and a key can also come from the person's Claude Code settings.
  it("ends a reply that Claude Code starts with an API key", async () => {
    for (const source of ["ANTHROPIC_API_KEY", "apiKeyHelper", "/login managed key"]) {
      const events = await collect(claude({ FAKE_MODE: "slow", FAKE_KEY_SOURCE: source }).chat(request()));
      expect(events, source).toEqual([expect.objectContaining({ type: "failed", reason: "not_subscription" })]);
    }
    expect((await collect(claude({}).chat(request()))).at(-1)).toMatchObject({ type: "completed" });
  });

  it("reports a usage limit and a crash", async () => {
    expect((await collect(claude({ FAKE_MODE: "error" }).chat(request()))).at(-1)).toMatchObject({ type: "failed", reason: "usage_limit" });
    const crash = (await collect(claude({ FAKE_MODE: "crash" }).chat(request()))).at(-1);
    expect(crash).toMatchObject({ type: "failed", reason: "crashed" });
    expect((crash as { message: string }).message).toContain("boom");
  });

  // The wording is Claude Code's own (read in the program, 2.1).
  it("tells a used-up plan from an error that only mentions a limit", async () => {
    const failed = async (message: string, extra: Record<string, string> = {}) => (await collect(claude({ FAKE_MODE: "error", FAKE_ERROR: message, ...extra }).chat(request()))).at(-1);
    for (const message of ["You've hit your session limit · resets 3pm (UTC)", "You've hit your limit", "You've hit your weekly limit", "5-hour limit reached ∙ resets 3pm", "You've hit your monthly spend limit",
      "You're out of extra usage", "Your org is out of usage · add funds to continue", "You're out of usage credits. Run /usage-credits to keep using Claude Code", "Usage limit reached"])
      expect(await failed(message), message).toMatchObject({ reason: "usage_limit" });
    for (const message of ["API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited", "API Error: 400 input length and `max_tokens` exceed context limit: 190000 + 32000 > 200000",
      "Context limit reached · /compact or /clear to continue", "API Error: 400 image exceeds the 5 MB size limit", "API Error: Rate limit reached"])
      expect(await failed(message), message).toMatchObject({ reason: "provider_error" });
    // A 429 is the plan's limit when Claude Code says the window refused the request.
    expect(await failed("API Error: Rate limit reached", { FAKE_RATE_LIMIT: JSON.stringify({ status: "rejected", rateLimitType: "five_hour", resetsAt: 1795050000 }) })).toMatchObject({ reason: "usage_limit", resetsAt: 1795050000 });
  }, 30_000);

  it("knows when a used-up plan resets: from the window that refused, or from the message", async () => {
    const failed = async (extra: Record<string, string>, model: string | null = null) => (await collect(claude({ FAKE_MODE: "error", ...extra }).chat(request({ model })))).at(-1);
    // Claude Code leaves out utilization in some refusals; status says that the window is full.
    expect(await failed({ FAKE_RATE_LIMIT: JSON.stringify({ status: "rejected", rateLimitType: "seven_day", resetsAt: 1795500000 }) })).toMatchObject({ reason: "usage_limit", resetsAt: 1795500000 });
    const told = await failed({ FAKE_ERROR: "You've hit your session limit · resets 3pm (UTC)" }) as { resetsAt: number };
    expect(new Date(told.resetsAt * 1000).toISOString()).toMatch(/T15:00:00/);
    expect(told.resetsAt * 1000).toBeGreaterThan(Date.now());
    // One model's own limit leaves the others usable, whether the model was asked for by its short or its full name.
    const opus = JSON.stringify({ status: "rejected", rateLimitType: "seven_day_opus", resetsAt: 1795500000 });
    for (const model of ["opus", "claude-opus-5-5"]) expect(await failed({ FAKE_RATE_LIMIT: opus }, model), model).toMatchObject({ limitModel: "opus", resetsAt: 1795500000 });
    expect(await failed({ FAKE_ERROR: "You've hit your Opus limit · resets 3pm (UTC)" }, "claude-opus-5-5")).toMatchObject({ reason: "usage_limit", limitModel: "opus" });
    expect(await failed({ FAKE_ERROR: "Fable 5.1 requires usage credits. /model to pick another model" }, "claude-fable-5")).toMatchObject({ reason: "usage_limit", limitModel: "fable" });
    expect(await failed({ FAKE_ERROR: "You've hit your session limit" }, "opus")).not.toHaveProperty("limitModel");
  }, 30_000);

  it("stops cleanly and keeps the text so far", async () => {
    const handle = claude({ FAKE_MODE: "slow" }).chat(request());
    const events = await collect(handle, (e) => { if (e.type === "delta" && e.text.startsWith("3")) handle.stop(); });
    expect(events.at(-1)).toMatchObject({ type: "cancelled" });
    expect((events.at(-1) as { text: string }).text).toContain("1 2 3");
  });

  it("ends a tool that ignores the stop request", async () => {
    const handle = claude({ FAKE_MODE: "stubborn" }, { stopGraceMs: 200 }).chat(request());
    const events = await collect(handle, (e) => { if (e.type === "delta") handle.stop(); });
    expect(events.at(-1)).toMatchObject({ type: "cancelled" });
  });

  it("ends a reply that keeps writing tool calls as text, long before the time limit", async () => {
    const t0 = Date.now();
    const events = await collect(claude({ FAKE_MODE: "stall-fake-tool" }, { idleMs: 60_000, timeoutMs: 60_000 }).chat(request()));
    expect(events.at(-1)).toMatchObject({ type: "failed", reason: "provider_error", message: "Claude Code tried to use a tool it does not have here, instead of answering." });
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("ends a reply that stops sending its answer", async () => {
    const events = await collect(claude({ FAKE_MODE: "stall" }, { idleMs: 300 }).chat(request()));
    expect(events.at(-1)).toMatchObject({ type: "failed", reason: "provider_error" });
    expect((events.at(-1) as { message: string }).message).toMatch(/stopped sending its answer/);
    expect((events.at(-1) as { text: string }).text).toBe("Starting the answer");
  });

  it("rejects a model name that is not plain", async () => {
    const events = await collect(claude({}).chat(request({ model: "opus & calc" })));
    expect(events).toEqual([expect.objectContaining({ type: "failed", reason: "provider_error" })]);
  });

  it("reports its status", async () => {
    expect(await claude({}).status()).toMatchObject({ installed: true, version: "9.9.9", signedIn: true, plan: "max", subscription: true, problem: null });
    expect(await claude({ FAKE_AUTH: "apikey" }).status()).toMatchObject({ subscription: false, problem: expect.stringContaining("API key") });
    expect(await new ClaudeCodeAdapter({ find: () => null }).status()).toMatchObject({ installed: false });
  });

  it("tells signed out, subscription and API-key sign-ins apart, and reports a tool that does not start", async () => {
    expect(await claude({ FAKE_AUTH: "signed-out" }).status()).toMatchObject({ installed: true, signedIn: false, authMethod: null, checkFailed: false });
    expect(await claude({}).status()).toMatchObject({ signedIn: true, authMethod: "subscription", checkFailed: false });
    expect(await claude({ FAKE_AUTH: "apikey" }).status()).toMatchObject({ signedIn: true, subscription: false, authMethod: "api_key" });
    const broken = new ClaudeCodeAdapter({ find: () => ({ path: path.join(dir, "missing.exe"), viaCmd: false, source: "native" }), env: env({}), settingsDir: dir });
    expect(await broken.status()).toMatchObject({ installed: true, checkFailed: true, binaryPath: path.join(dir, "missing.exe"), source: "native" });
  });
});

describe("Codex adapter", () => {
  it("streams a reply with usage and limits, in a read-only thread that grants nothing", async () => {
    const events = await collect(codex({}).chat(request({ provider: "codex", model: "gpt-6.1-sol", effort: "high" })));
    expect(events[0]).toEqual({ type: "started", model: "gpt-6.1-sol" });
    expect(deltas(events)).toBe("Hello world");
    expect(events.at(-1)).toEqual({
      type: "completed", text: "Hello world", usage: { inputTokens: 100, outputTokens: 7, cachedInputTokens: 40 }, // the last update, not the sum of both
      limits: [{ label: "5-hour limit", usedPercent: 19, windowMinutes: 300 }],
    });
    const log = readLog();
    expect(log.thread).toMatchObject({ approvalPolicy: "never", sandbox: "read-only", ephemeral: true, model: "gpt-6.1-sol", cwd: cwdDir });
    expect(log.turn).toMatchObject({ threadId: "th-1", effort: "high" });
    expect(log.apiKeyReached).toBe(false);
  });

  // Phase 7.1: a team agent's thread gets none of Codex's own tools from the person's global config; the person's chat,
  // Work directly (its own folder, commands and browser) and the Manager keep Codex as configured.
  it("turns off Codex's own tools only for a team agent's text request, and only features this Codex lists", async () => {
    await collect(codex({}).chat(request({ provider: "codex", raw: true })));
    const team = readLog().argv as string[];
    expect(team.filter((a, i) => team[i - 1] === "--disable").sort()).toEqual(["computer_use", "plugins", "shell_tool"]);
    expect(team).not.toContain("not_a_text_feature");
    for (const more of [{}, { workFolder: cwdDir }, { raw: true, workFolder: cwdDir }, { raw: true, coordinatorOnly: true }]) {
      await collect(codex({}).chat(request({ provider: "codex", ...more })));
      expect(readLog().argv).not.toContain("--disable");
    }
  });

  it("uses the final message when no partial text arrives", async () => {
    const events = await collect(codex({ FAKE_MODE: "final-only" }).chat(request({ provider: "codex" })));
    expect(events.at(-1)).toMatchObject({ type: "completed", text: "Only the final text" });
  });

  it("declines any approval request", async () => {
    await collect(codex({ FAKE_MODE: "approval" }).chat(request({ provider: "codex" })));
    expect(readLog().approvalAnswer).toEqual({ decision: "decline" });
  });

  it("refuses to send anything without a ChatGPT plan", async () => {
    for (const [auth, reason] of [["apikey", "not_subscription"], ["none", "not_signed_in"]] as const) {
      const events = await collect(codex({ FAKE_AUTH: auth }).chat(request({ provider: "codex" })));
      expect(events.at(-1)).toMatchObject({ type: "failed", reason });
      expect(fs.existsSync(logFile)).toBe(false);
    }
  });

  // A person signed in with ChatGPT can still have another model_provider, with its own paid key, in Codex's config.
  it("sends nothing when Codex's config points at another model provider", async () => {
    for (const more of [{}, { raw: true, session: { id: "11111111-1111-4111-8111-111111111111", resume: false } }]) {
      const events = await collect(codex({ FAKE_PROVIDER: "openrouter" }).chat(request({ provider: "codex", ...more })));
      expect(events).toEqual([expect.objectContaining({ type: "failed", reason: "not_subscription", message: expect.stringContaining("openrouter") })]);
      expect(readLog().turn).toBeUndefined();
    }
  });

  it("reports the usage limit and a crash", async () => {
    expect((await collect(codex({ FAKE_MODE: "usage-limit" }).chat(request({ provider: "codex" })))).at(-1)).toMatchObject({ type: "failed", reason: "usage_limit" });
    expect((await collect(codex({ FAKE_MODE: "crash" }).chat(request({ provider: "codex" })))).at(-1)).toMatchObject({ type: "failed", reason: "crashed" });
  });

  it("keeps the reset time when the limit arrives as an error notification, before the turn ends", async () => {
    const limited = async (extra: Record<string, string>) => (await collect(codex({ FAKE_MODE: "usage-limit-error", ...extra }).chat(request({ provider: "codex" })))).at(-1);
    const full = { usedPercent: 100, windowDurationMins: 300, resetsAt: 1795050000 };
    const week = { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1795500000 };
    expect(await limited({ FAKE_LIMITS: JSON.stringify([{ primary: full }]) })).toMatchObject({ type: "failed", reason: "usage_limit", resetsAt: 1795050000 });
    // Both windows are full: Codex answers again when the last one resets.
    expect(await limited({ FAKE_LIMITS: JSON.stringify([{ primary: full, secondary: week }]) })).toMatchObject({ resetsAt: 1795500000 });
    // Updates are sparse: one without the weekly window does not clear it.
    expect(await limited({ FAKE_LIMITS: JSON.stringify([{ primary: { ...full, usedPercent: 20 }, secondary: week }, { primary: { ...full, usedPercent: 21 } }]) })).toMatchObject({ resetsAt: 1795500000 });
    // No window says it: the message does.
    const before = Date.now() / 1000;
    const told = await limited({ FAKE_ERROR: "You've hit your usage limit. Try again in 2 hours." }) as { resetsAt: number };
    expect(told.resetsAt - before).toBeGreaterThan(7190);
    expect(told.resetsAt - before).toBeLessThan(7290);
    expect(await limited({})).toMatchObject({ reason: "usage_limit", resetsAt: null });
  });

  it("stops with turn/interrupt", async () => {
    const handle = codex({ FAKE_MODE: "slow" }).chat(request({ provider: "codex" }));
    const events = await collect(handle, (e) => { if (e.type === "delta" && e.text.startsWith("3")) handle.stop(); });
    expect(events.at(-1)).toMatchObject({ type: "cancelled" });
    expect((events.at(-1) as { text: string }).text).toContain("1 2 3");
  });

  it("reports status with models, efforts and limits, hiding hidden models", async () => {
    expect(await codex({}).status()).toMatchObject({
      installed: true, version: "9.9.9", signedIn: true, plan: "plus", subscription: true, problem: null,
      models: [{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol", efforts: ["low", "high"], isDefault: true }],
      limits: [{ label: "5-hour limit", usedPercent: 18, windowMinutes: 300 }, { label: "7-day limit", usedPercent: 3, windowMinutes: 10080 }],
    });
    expect(await codex({ FAKE_AUTH: "apikey" }).status()).toMatchObject({ subscription: false, problem: expect.stringContaining("API key") });
  });

  it("tells signed out, ChatGPT and API-key sign-ins apart", async () => {
    expect(await codex({ FAKE_AUTH: "none" }).status()).toMatchObject({ installed: true, signedIn: false, authMethod: null });
    expect(await codex({}).status()).toMatchObject({ signedIn: true, authMethod: "subscription" });
    expect(await codex({ FAKE_AUTH: "apikey" }).status()).toMatchObject({ signedIn: true, subscription: false, authMethod: "api_key" });
  });
});

describe("Claude Code usage windows", () => {
  it("reads every window, the limiting one, and ignores what it cannot read", async () => {
    const { limitsFromClaude } = await import("./claude-code.js");
    const all = limitsFromClaude({ windows: { five_hour: { utilization: 0.5 }, seven_day: { utilization: 1.2, resetsAt: 9 }, seven_day_opus: { utilization: 0.1 } } });
    expect([...all.values()]).toEqual([
      { label: "7-day Opus limit", model: "opus", usedPercent: 10, windowMinutes: 10080, resetsAt: null },
      { label: "5-hour limit", usedPercent: 50, windowMinutes: 300, resetsAt: null },
      { label: "7-day limit", usedPercent: 120, windowMinutes: 10080, resetsAt: 9 },
    ]);
    // Current Claude Code: the limiting window at the top, and every window under unifiedWindows.
    const unified = limitsFromClaude({ status: "allowed", rateLimitType: "five_hour", utilization: 0.08, resetsAt: 100, unifiedWindows: { five_hour: { utilization: 0.08, resetsAt: 100, status: "allowed" }, seven_day: { utilization: 0.31, resetsAt: 200 }, seven_day_overage_included: { utilization: 0.5, resetsAt: 300 } } });
    expect([...unified.values()]).toEqual([
      { label: "5-hour limit", usedPercent: 8, windowMinutes: 300, resetsAt: 100 },
      { label: "7-day limit", usedPercent: 31, windowMinutes: 10080, resetsAt: 200 },
    ]);
    expect([...limitsFromClaude({ rateLimitType: "seven_day", utilization: 0.07 }).values()]).toEqual([{ label: "7-day limit", usedPercent: 7, windowMinutes: 10080, resetsAt: null }]);
    expect([...limitsFromClaude({ rateLimitType: "five_hour", utilization: 42 }).values()][0]!.usedPercent).toBe(42);
    expect(limitsFromClaude({ status: "allowed" }).size).toBe(0);
    // A refusing window is full, also when the reply went on with paid extra usage: the next request is then not sent.
    expect([...limitsFromClaude({ status: "rejected", rateLimitType: "five_hour", resetsAt: 100, overageStatus: "allowed", isUsingOverage: true }).values()]).toEqual([{ label: "5-hour limit", usedPercent: 100, windowMinutes: 300, resetsAt: 100 }]);
    expect([...limitsFromClaude({ status: "rejected", rateLimitType: "five_hour", utilization: 0.99 }).values()][0]!.usedPercent).toBe(100);
    expect(limitsFromClaude({ rateLimitType: "five_hour", utilization: "high" }).size).toBe(0);
    expect(limitsFromClaude(null).size).toBe(0);
    const before = limitsFromClaude({ rateLimitType: "five_hour", utilization: 0.1 });
    expect([...limitsFromClaude({ rateLimitType: "seven_day", utilization: 0.2 }, before).keys()]).toEqual(["five_hour", "seven_day"]);
  });
});

// An agent's reasoning level reaches Claude Code as --effort, when it is one Claude Code names and the installed
// version takes the flag. Before, the level was dropped, so two levels ran the same.
describe("Claude Code reasoning level", () => {
  it("adds --effort for a level Claude Code names, and nothing for any other word", () => {
    expect(CLAUDE_EFFORTS).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(claudeArgs("s", "opus", false, false, false, null, null, "high").slice(-4)).toEqual(["--model", "opus", "--effort", "high"]);
    expect(claudeArgs("s", null, true, false, false, null, null, "xhigh").slice(-2)).toEqual(["--effort", "xhigh"]);
    for (const level of [null, "minimal", "none", "HIGH", "high --model x"]) expect(claudeArgs("s", "opus", false, false, false, null, null, level), String(level)).not.toContain("--effort");
  });

  it("passes the level on when the installed Claude Code takes --effort, and leaves it out when it does not", async () => {
    await collect(claude({}).chat(request({ model: "claude-opus-5-5", effort: "medium" })));
    const args = readLog().args as string[];
    expect(args.slice(args.indexOf("--effort"), args.indexOf("--effort") + 2)).toEqual(["--effort", "medium"]);
    expect(await claude({}).takesEffort()).toBe(true);
    const old = claude({ FAKE_NO_EFFORT: "1" });
    expect(await old.takesEffort()).toBe(false);
    const events = await collect(old.chat(request({ model: "claude-opus-5-5", effort: "medium" })));
    expect(events.at(-1)?.type).toBe("completed");
    expect(readLog().args).not.toContain("--effort");
    await collect(claude({}).chat(request({ model: "sonnet", effort: "minimal" })));
    expect(readLog().args).not.toContain("--effort");
    await collect(claude({}).chat(request({ model: "sonnet" })));
    expect(readLog().args).not.toContain("--effort");
  });
});
