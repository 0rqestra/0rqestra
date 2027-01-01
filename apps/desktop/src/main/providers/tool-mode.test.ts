import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_GITHUB_DENIED } from "../github/agent-guard.js";
import { ClaudeCodeAdapter, claudeArgs, teamToolEnv, WORK_DENIED_COMMANDS, WORK_MAX_TURNS, withoutSecrets } from "./claude-code.js";
import { CodexAdapter } from "./codex.js";
import type { ChatEvent, ChatHandle, ChatRequest } from "./types.js";

// Tool mode (team/tool-workspace.ts): a team agent's request with a work folder (its own copy of the project). These
// tests use the fake command-line tools in test-fixtures; no real Claude Code or Codex is started.

const fixtures = path.join(__dirname, "test-fixtures");
const node = { path: process.execPath, viaCmd: false };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-tool-mode-"));
const copy = fs.mkdtempSync(path.join(os.tmpdir(), "orq-tool-copy-"));
afterAll(() => {
  for (const d of [root, copy]) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 }); } catch { /* a leftover temporary folder is harmless */ }
});
let logFile: string;
beforeEach(() => { logFile = path.join(fs.mkdtempSync(path.join(root, "log-")), "log.json"); });

const secrets = { GH_TOKEN: "ghp_should_not_pass", STRIPE_SECRET_KEY: "sk_live_should_not_pass", DATABASE_URL: "postgres://u:p@h/db" };
const env = () => ({ ...process.env, FAKE_LOG: logFile, ...secrets });
const readLog = () => JSON.parse(fs.readFileSync(logFile, "utf8"));
const tool = (over: Partial<ChatRequest> = {}): ChatRequest => ({ provider: "claude", model: null, effort: null, history: [], text: "TEAM PROMPT: build the page", cwd: root, raw: true, workFolder: copy, workCommands: true, ...over });
async function collect(handle: ChatHandle): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for await (const e of handle.events) events.push(e);
  return events;
}

describe("a team agent with tools", () => {
  it("gets Work directly's tools and limits, with every GitHub and destructive command still refused", () => {
    const args = claudeArgs("/s.json", "opus", true, true, false, null, { id: "11111111-2222-3333-4444-555555555555", resume: true });
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Edit,Write,Glob,Grep,Bash");
    expect(args[args.indexOf("--max-turns") + 1]).toBe(String(WORK_MAX_TURNS));
    const denied = args.slice(args.indexOf("--disallowedTools") + 1, args.indexOf("--permission-mode"));
    for (const rule of [...WORK_DENIED_COMMANDS, ...CLAUDE_GITHUB_DENIED, "Bash(git push:*)", "Bash(gh pr create:*)", "WebFetch", "Agent", "mcp__*"]) expect(denied).toContain(rule);
    // The lead builder continues its conversation in its one copy; without a session nothing is kept.
    expect(args.slice(args.indexOf("--resume"), args.indexOf("--resume") + 2)).toEqual(["--resume", "11111111-2222-3333-4444-555555555555"]);
    expect(claudeArgs("/s.json", null, true, true)).toContain("--no-session-persistence");
  });

  it("gets no GitHub sign-in and no secret-like variables in its environment", () => {
    const out = teamToolEnv({ PATH: "/bin", HOME: "/h", LANG: "sv", ...secrets, GITHUB_TOKEN: "x", NPM_TOKEN: "x", MY_PASSWORD: "x", SSH_AUTH_SOCK: "/s", AWS_SESSION_TOKEN: "x", NODE_ENV: "development" });
    expect(out).toMatchObject({ PATH: "/bin", HOME: "/h", LANG: "sv", NODE_ENV: "development" });
    for (const gone of [...Object.keys(secrets), "GITHUB_TOKEN", "NPM_TOKEN", "MY_PASSWORD", "SSH_AUTH_SOCK", "AWS_SESSION_TOKEN"]) expect(out).not.toHaveProperty(gone);
    // git's credential helper is emptied and ssh gets no key: a push that slips past the rules has nothing to sign in with.
    expect(out.GIT_CONFIG_KEY_0).toBe("credential.helper");
    expect(out.GIT_CONFIG_VALUE_0).toBe("");
    expect(withoutSecrets({ A: "1", CLIENT_SECRET: "x" })).toEqual({ A: "1" });
  });

  it("runs Claude Code in its copy, on the runner's own prompt, with the clean environment", async () => {
    const events = await collect(new ClaudeCodeAdapter({ find: () => node, prefixArgs: [path.join(fixtures, "fake-claude-chat.mjs")], env: env(), settingsDir: path.dirname(logFile) }).chat(tool()));
    expect(events.at(-1)).toMatchObject({ type: "completed" });
    const log = readLog();
    expect(log.prompt).toBe("TEAM PROMPT: build the page");
    expect(fs.realpathSync(log.envSeen.cwd)).toBe(fs.realpathSync(copy));
    expect(log.envSeen).toMatchObject({ GH_TOKEN: false, STRIPE_SECRET_KEY: false, DATABASE_URL: false, credentialHelper: "" });
    expect(log.args).toContain("Bash(git push:*)");
    expect(log.apiKeyReached).toBe(false);
  });

  it("runs Codex in its copy in the workspace-write sandbox with network for packages, with the clean environment", async () => {
    const events = await collect(new CodexAdapter({ find: () => node, prefixArgs: [path.join(fixtures, "fake-codex-chat.mjs")], env: env() }).chat(tool({ provider: "codex" })));
    expect(events.at(-1)).toMatchObject({ type: "completed" });
    const log = readLog();
    expect(log.thread).toMatchObject({ cwd: copy, sandbox: "workspace-write", approvalPolicy: "never" });
    expect(log.turn.sandboxPolicy).toMatchObject({ type: "workspaceWrite", networkAccess: true, writableRoots: [copy, path.join(copy, ".git")] });
    expect(JSON.stringify(log.turn.input)).toContain("TEAM PROMPT: build the page");
    expect(log.envSeen).toMatchObject({ GH_TOKEN: false, STRIPE_SECRET_KEY: false, DATABASE_URL: false, credentialHelper: "" });
  });

  it("keeps Codex's Work directly without network", async () => {
    await collect(new CodexAdapter({ find: () => node, prefixArgs: [path.join(fixtures, "fake-codex-chat.mjs")], env: env() }).chat(tool({ provider: "codex", raw: false })));
    const log = readLog();
    expect(log.turn.sandboxPolicy).toMatchObject({ type: "workspaceWrite", networkAccess: false });
  });

  it("leaves Work directly as it was: its own prompt and environment", async () => {
    await collect(new ClaudeCodeAdapter({ find: () => node, prefixArgs: [path.join(fixtures, "fake-claude-chat.mjs")], env: env(), settingsDir: path.dirname(logFile) }).chat(tool({ raw: false })));
    const log = readLog();
    expect(JSON.stringify(log.prompt)).toContain("You work directly in the user's project folder");
    // Work directly keeps the other variables it always had (only the GitHub sign-in is taken away there).
    expect(log.envSeen).toMatchObject({ GH_TOKEN: false, STRIPE_SECRET_KEY: true });
  });
});
