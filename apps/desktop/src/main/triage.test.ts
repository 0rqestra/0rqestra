import { describe, expect, it, vi } from "vitest";
import { parseTriage, triage, TRIAGE_THRESHOLD, TRIAGE_TIMEOUT_MS, triagePrompt, triageRules } from "./triage";

// The cheapest model, faked (the tests never call a real one).
const model = (reply: string, delayMs = 0) => vi.fn((_prompt: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
  const timer = setTimeout(() => resolve(reply), delayMs);
  signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); });
}));

describe("layer 1, the traffic cop", () => {
  it("decides clear messages in code, without asking a model", async () => {
    const ask = model('{"route":"answer","confidence":0.99,"reason":"x"}');
    for (const [text, route] of [
      ["Tack, det ser jättebra ut!", "answer"],
      ["Vad är skillnaden mellan let och const?", "answer"],
      ["Kan du förklara hur en for-loop fungerar?", "answer"],
      ["Gör den bättre", "clarify"],
      ["Ändra färgen på knappen till blå", "quick_fix"],
      ["Kan du ändra färgen på knappen till blå?", "quick_fix"],
      ["Byt ut 'Logga in' mot 'Sign in' på knappen", "quick_fix"],
      ["Ändra porten från 3000 till 8080 i server.js", "quick_fix"],
      ["Bygg ett Snake-spel med poäng, nivåer och highscore", "orchestrate"],
      ["Varför kraschar appen när jag klickar på Spara?", "orchestrate"],
      ["Add a REST endpoint and a button in the UI that calls it", "orchestrate"],
    ] as const) {
      const r = await triage(text, { ask });
      expect([text, r.route, r.source]).toEqual([text, route, "rules"]);
      expect(r.confidence).toBeGreaterThanOrEqual(TRIAGE_THRESHOLD);
    }
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks the cheapest model only when the rules are unsure, and takes its route when it is sure", async () => {
    const text = "Lägg till sökning i produktlistan som filtrerar medan man skriver";
    expect(triageRules(text).confidence).toBeLessThan(TRIAGE_THRESHOLD);
    const ask = model('{"route":"orchestrate","confidence":0.93,"reason":"a feature over several files"}');
    expect(await triage(text, { ask })).toEqual({ route: "orchestrate", confidence: 0.93, reason: "a feature over several files", source: "model" });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]![0]).toBe(triagePrompt(text));
  });

  it("orchestrates when the model is unsure, too slow, or answers anything but the JSON", async () => {
    const text = "Lägg till sökning i produktlistan som filtrerar medan man skriver";
    const unsure = await triage(text, { ask: model('{"route":"quick_fix","confidence":0.6,"reason":"maybe"}') });
    expect(unsure).toMatchObject({ route: "orchestrate", source: "fail-safe" });
    vi.useFakeTimers();
    try {
      const slow = model('{"route":"quick_fix","confidence":0.99,"reason":"late"}', TRIAGE_TIMEOUT_MS + 500);
      const pending = triage(text, { ask: slow });
      await vi.advanceTimersByTimeAsync(TRIAGE_TIMEOUT_MS);
      expect(await pending).toMatchObject({ route: "orchestrate", source: "fail-safe", reason: "quick check too slow" });
      expect(slow.mock.calls[0]![1].aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    for (const reply of ['```json\n{"route":"answer","confidence":0.9,"reason":"x"}\n```', "answer", '{"route":"build","confidence":0.9,"reason":"x"}', '{"route":"answer","confidence":2,"reason":"x"}', '{"route":"answer","confidence":0.9,"reason":"x","extra":1}']) {
      expect(await triage(text, { ask: model(reply) }), reply).toMatchObject({ route: "orchestrate", source: "fail-safe" });
    }
    const failing = vi.fn(() => Promise.reject(new Error("offline")));
    expect(await triage(text, { ask: failing })).toMatchObject({ route: "orchestrate", source: "fail-safe", reason: "quick check failed" });
    // No model to ask (no Orqestra AI, or the check is off): the unsure message is orchestrated too.
    expect(await triage(text)).toMatchObject({ route: "orchestrate", source: "fail-safe" });
  });

  it("accepts only the exact JSON asked for", () => {
    expect(parseTriage(' {"route":"clarify","confidence":0.9,"reason":"vague"} ')).toEqual({ route: "clarify", confidence: 0.9, reason: "vague" });
    expect(parseTriage('{"route":"clarify","confidence":"0.9","reason":"vague"}')).toBeNull();
    expect(parseTriage("[]")).toBeNull();
    expect(parseTriage('{"route":"clarify","confidence":0.9}')).toBeNull();
  });

  it("keeps the model's prompt short and puts the message last", () => {
    const prompt = triagePrompt("Hej");
    expect(prompt.endsWith("Message:\nHej")).toBe(true);
    expect(prompt.length).toBeLessThan(700);
    expect(triagePrompt("x".repeat(5000)).length).toBeLessThan(2700);
  });
});
