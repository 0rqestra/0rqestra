// A tool that was signed in when the reply started can still be refused by its company while it answers: an expired
// OAuth session ("Failed to authenticate: OAuth session expired" from Claude Code), a revoked token, a 401. The
// adapters report those as provider_error or crashed; this turns them into not_signed_in, so Auto moves on to another
// signed-in AI and a model the person chose shows how to sign in again (Friends §7). One model's sign-in problem must
// never stop the reply, or the team, when another AI can do it.
import type { ChatEvent, ToolId } from "./types";

const AUTH_PROBLEM = /failed to authenticate|oauth[^.\n]{0,40}(expired|invalid|revoked)|session (has )?expired|(access|refresh|auth) token[^.\n]{0,20}(expired|invalid|revoked)|invalid[_ ](api[_ ]?key|grant|x-api-key)|unauthori[sz]ed|\b401\b|not (logged|signed) in|please (run )?\/login|re-?authenticate|authentication (failed|required|error)/i;

const NAME: Record<string, string> = { claude: "Claude Code", codex: "Codex", gemini: "Antigravity CLI", copilot: "GitHub Copilot CLI", kimi: "Kimi Code" };

export function isAuthProblem(message: string): boolean {
  return AUTH_PROBLEM.test(message);
}

type Failed = Extract<ChatEvent, { type: "failed" }>;

export function asSignInProblem(event: Failed, tool: ToolId | string): Failed {
  if (event.reason !== "provider_error" && event.reason !== "crashed") return event;
  if (!isAuthProblem(event.message)) return event;
  const name = NAME[tool] ?? "This AI";
  const how = tool === "claude" ? "run claude in a terminal and type /login" : tool === "codex" ? "run codex login in a terminal" : "open AI accounts and choose Sign in";
  return { ...event, reason: "not_signed_in", message: `${name}'s sign-in has expired or was refused (${event.message.replace(/\s+/g, " ").trim().slice(0, 160)}). To use it again, ${how}, then try again. AI accounts shows how.` };
}
