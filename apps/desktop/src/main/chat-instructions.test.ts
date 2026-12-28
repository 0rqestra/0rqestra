import { describe, expect, it } from "vitest";
import { MAX_INSTRUCTIONS, parseSend } from "./chat-service.js";
import { memorySection } from "./providers/history.js";

// The person's own instructions for every chat (Settings → General) reach the AI first in what it remembers.
const base = { requestId: "req-00001", projectId: "p1", provider: "claude", model: null, effort: null, text: "hej", history: [] };
const line = (text: string) => `The person's own instructions for every chat (from Settings): ${text}`;

describe("instructions for every chat", () => {
  it("go first in what the AI remembers, on one line, before the project's own facts", () => {
    const sent = parseSend({ ...base, instructions: "  Answer in Swedish.\n\nKeep it short.  ", memory: ["The app is called Lyftlogg."] });
    expect(sent.memory).toEqual([line("Answer in Swedish. Keep it short."), "The app is called Lyftlogg."]);
    expect(memorySection(sent.memory ?? [])).toContain(`- ${line("Answer in Swedish. Keep it short.")}\n- The app is called Lyftlogg.`);
  });
  it("also reach a chat with no saved facts, and leave the request as before when there are none", () => {
    expect(parseSend({ ...base, instructions: "Use metric units." }).memory).toEqual([line("Use metric units.")]);
    for (const instructions of [undefined, "", "   \n ", 5, ["a"], null]) expect(parseSend({ ...base, instructions }).memory).toBeUndefined();
    expect(parseSend({ ...base, memory: [" A fact. "] }).memory).toEqual(["A fact."]);
  });
  it("are cut at the limit, and the project's facts are still checked", () => {
    const sent = parseSend({ ...base, instructions: "x".repeat(MAX_INSTRUCTIONS + 500) });
    expect(sent.memory?.[0]).toBe(line("x".repeat(MAX_INSTRUCTIONS)));
    expect(() => parseSend({ ...base, instructions: "ok", memory: ["x".repeat(301)] })).toThrow(/memory/);
  });
});
