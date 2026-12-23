import { describe, expect, it } from "vitest";
import { buildPrompt, buildPromptParts } from "./history.js";
import type { ChatTurn, TeamMember } from "./types.js";

// A chat reply's prompt in two parts for the prompt cache (claude-code.ts): the rules, the same from one message to the
// next, and what changes. Measured here in characters (about four per token); nothing may be left out or added.
const blocks = (s: string) => s.split("\n\n").filter(Boolean).sort();
const turns = (n: number, len: number): ChatTurn[] => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `${i % 2 ? "Answer" : "Question"} ${i}: ${"word ".repeat(Math.floor(len / 5))}` }));
const TEAM: TeamMember[] = [{ name: "Builder", role: "Developer", ready: true, tool: "claude", priority: 1 } as TeamMember];

describe("a chat prompt for the cache", () => {
  const cases: [string, Parameters<typeof buildPrompt>][] = [
    ["Chats, first message", [[], "Hi"]],
    ["Chats, a long conversation", [turns(40, 1500), "And the price?"]],
    ["a project, a build request", [[], "Build a landing page for my bakery", [], null, "auto", ["The shop is called Bageri Ek."]]],
    ["a project with an agent", [turns(6, 300), "What colours did we pick?", TEAM, "Team status: idle", "auto", []]],
  ];

  it("holds every block of the whole prompt, nothing more and nothing less", () => {
    for (const [, args] of cases) {
      const whole = buildPrompt(...args);
      const parts = buildPromptParts(...args);
      expect(blocks([parts.stable, parts.text].join("\n\n"))).toEqual(blocks(whole));
    }
  });

  it("keeps the rules the same from one message to the next, and everything that changes out of them", () => {
    const a = buildPromptParts([], "Hi");
    const b = buildPromptParts(turns(4, 200), "What is a good name for a bakery?", undefined, null, "auto", ["Likes short names"]);
    expect(a.stable).toBe(b.stable);
    for (const changing of ["Hi", "good name for a bakery", "Likes short names", "Question 0"]) expect(a.stable + b.stable).not.toContain(changing);
    expect(b.text).toContain("User: What is a good name for a bakery?");
    expect(b.text).toContain("Likes short names");
  });

  it("sends a small part with each message once the rules are cached", () => {
    const first = buildPromptParts([], "Hi");
    expect(first.stable.length).toBeGreaterThan(4000);
    expect(first.text.length).toBeLessThan(400);
    const build = buildPromptParts([], "Build a landing page for my bakery", [], null, "auto", []);
    expect(build.stable.length).toBeGreaterThan(12_000);
    expect(build.text.length).toBeLessThan(800);
  });

  it("gives a coordinating Manager's rules to the cache too, and keeps its compact picture in the message", () => {
    const team: TeamMember[] = [{ name: "Builder", role: "Developer", ready: true, tool: "claude", priority: 1 } as TeamMember, { name: "Lead", role: "Manager", ready: true, tool: "claude", priority: 1 } as TeamMember];
    const args = (history: ChatTurn[], text: string): Parameters<typeof buildPrompt> => [history, text, team, null, "auto", [], undefined, true];
    const a = buildPromptParts(...args([], "How is it going?"));
    const b = buildPromptParts(...args(turns(4, 200), "Is the login page done?"));
    expect(a.stable).toBeTruthy();
    expect(a.stable).toBe(b.stable);
    expect(blocks([a.stable, a.text].join("\n\n"))).toEqual(blocks(buildPrompt(...args([], "How is it going?"))));
    for (const changing of ["How is it going?", "Builder", "Question 0"]) expect(a.stable + b.stable).not.toContain(changing);
    expect(b.text).toContain("User: Is the login page done?");
  });
});
