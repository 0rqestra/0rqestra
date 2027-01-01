import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adviseAssessment, assessTask, explainChoice, FRONTIER_SCORE, IntelligentRouter, modelTier, planningEffort, planningEffortFloor, qualityForScore, RoutingTelemetry, strongWorkEffort, type RoutingCandidate } from "./intelligent-routing.js";
import { profileOf } from "./model-profiles.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe("shared intelligent router", () => {
  it("routes a small visual polish task lightly, regardless of Builder role", () => {
    expect(assessTask({ surface: "team", role: "Builder", text: "Change the button color and spacing", deliverables: 1 }).need).toBe("light");
  });

  it("uses task signals and quality retries to increase capacity", () => {
    const simple = { surface: "chat" as const, text: "Hello" };
    expect(assessTask(simple).need).toBe("light");
    expect(assessTask({ ...simple, retryLevel: 1 }).need).toBe("standard");
    expect(assessTask({ ...simple, retryLevel: 2 }).need).toBe("strong");
    expect(assessTask({ surface: "team", text: "Migrate the database schema with encryption and auth checks", deliverables: 3, dependencies: 2, acceptanceChecks: 3, review: true }).need).toBe("strong");
    expect(assessTask({ surface: "chat", text: "x".repeat(15_000) }).need).toBe("light");
  });

  it("ranks by task fit, available quota and budget without selecting a stronger model automatically", () => {
    const router = new IntelligentRouter();
    const candidates: RoutingCandidate[] = [
      { provider: "strong", model: "opus", tier: "strong", strengths: ["design"], inputPrice: 15, outputPrice: 60 },
      { provider: "light", model: "haiku", tier: "light", strengths: ["design"], inputPrice: 0.01, outputPrice: 0.01 },
      { provider: "standard", model: "sonnet", tier: "standard", strengths: ["design"], inputPrice: 3, outputPrice: 15 },
    ];
    const task = { surface: "chat" as const, text: "Change the button color" };
    expect(router.choose(task, candidates)?.model).toBe("haiku");
    expect(router.choose(task, candidates, { budgetMicros: 100 })?.provider).toBe("light");
    expect(router.choose(task, candidates.map((candidate) => ({ ...candidate, quotaRemaining: 0 })))).toBeNull();
  });

  it("learns from aggregate outcomes and persists no prompt or response text", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orqestra-router-"));
    dirs.push(dir);
    const file = path.join(dir, "routing.json");
    const telemetry = new RoutingTelemetry(file);
    const router = new IntelligentRouter(telemetry);
    const task = { surface: "chat" as const, text: "secret prompt: hello" };
    const candidates: RoutingCandidate[] = [
      { provider: "historical-failures", model: "standard-a", tier: "light" },
      { provider: "historical-success", model: "standard-b", tier: "light" },
    ];
    for (let i = 0; i < 4; i += 1) router.record({ provider: candidates[0]!.provider, model: candidates[0]!.model, task, passed: false, elapsedMs: 900, retryCount: 1 });
    for (let i = 0; i < 4; i += 1) router.record({ provider: candidates[1]!.provider, model: candidates[1]!.model, task, passed: true, elapsedMs: 300, costMicros: 10 });
    expect(router.choose(task, candidates)?.provider).toBe("historical-success");
    const stored = fs.readFileSync(file, "utf8");
    expect(stored).toContain("historical-success");
    expect(stored).not.toContain("secret prompt");
    expect(stored).not.toContain("hello");
    expect(new RoutingTelemetry(file).profile("historical-success", "standard-b", "chat")).toMatchObject({ samples: 4, passRate: 1, averageCostMicros: 10, averageElapsedMs: 300 });
  });

  // Orqestra AI's five models, as the gateway lists them: prices (USD per million tokens) and reasoning levels.
  const FIVE: RoutingCandidate[] = [
    { provider: "orqestra-ai", model: "gpt-6.2-sol", inputPrice: 2, outputPrice: 10, efforts: ["low", "medium", "high", "xhigh", "max"], abilities: ["tools", "vision", "pdf"] },
    { provider: "orqestra-ai", model: "gpt-6-luna", inputPrice: 0.1, outputPrice: 0.5, efforts: ["none", "low", "medium", "high", "xhigh", "max"], abilities: ["tools", "vision", "pdf"] },
    { provider: "orqestra-ai", model: "gpt-5.6-terra", inputPrice: 2, outputPrice: 12, efforts: [], abilities: ["tools", "vision"] },
    { provider: "orqestra-ai", model: "claude-sonnet-5-5", inputPrice: 2, outputPrice: 10, efforts: [], abilities: ["tools", "vision", "pdf"] },
    { provider: "orqestra-ai", model: "claude-haiku-5-5", inputPrice: 0.1, outputPrice: 0.5, efforts: [], abilities: ["tools", "vision", "pdf"] },
  ];
  const pick = (router: IntelligentRouter, task: Parameters<IntelligentRouter["choose"]>[0], options = {}) => { const c = router.choose(task, FIVE, options); return c ? `${c.model}/${c.effort ?? "-"}` : null; };

  it("takes the cheapest model and reasoning level expected to be good enough, and more only when the task needs it", () => {
    const router = new IntelligentRouter();
    // A quick question: a small model (Haiku costs about what Luna does without reasoning, and is expected to answer
    // better).
    expect(pick(router, { surface: "chat", text: "Vad heter Frankrikes huvudstad?" })).toBe("claude-haiku-5-5/-");
    // Writing: Haiku is expected to be enough and costs least.
    expect(pick(router, { surface: "chat", text: "Skriv ett kort mejl till min lärare om att jag är sjuk." })).toBe("claude-haiku-5-5/-");
    // A calculation: Luna with more reasoning before any large model.
    expect(pick(router, { surface: "chat", text: "Räkna ut 48271 * 9137." })).toMatch(/^gpt-6-luna\/(low|medium|high)$/);
    // A hard bug with a migration: a strong model.
    const hard = router.choose({ surface: "tool-engine", text: "Debug the race condition in the database migration and fix the failing tests", agentic: true }, FIVE)!;
    expect(["gpt-6.2-sol", "claude-sonnet-5-5"]).toContain(hard.model);
    expect(hard.sufficient).toBe(true);
    // The dearest model per output token (Terra) is not chosen for anything here.
    for (const text of ["Hej", "Skriv en uppsats om Rom", "Bygg en app med inloggning och databas", "Bevisa att roten ur 2 är irrationell", "Granska säkerheten i autentiseringen"]) {
      expect(router.choose({ surface: "chat", text }, FIVE)!.model).not.toBe("gpt-5.6-terra");
    }
  });

  it("escalates with retries: more reasoning, then a stronger model, and says when nothing is expected to be enough", () => {
    const router = new IntelligentRouter();
    const task = { surface: "tool-engine" as const, text: "Fix the failing test in utils.ts", agentic: true };
    const first = router.choose(task, FIVE)!;
    const second = router.choose({ ...task, retryLevel: 1 }, FIVE, { avoid: [first.model] })!;
    const third = router.choose({ ...task, retryLevel: 2 }, FIVE, { avoid: [first.model, second.model] })!;
    expect(second.requiredQuality).toBeGreaterThan(first.requiredQuality);
    expect(third.requiredQuality).toBeGreaterThan(second.requiredQuality);
    expect(third.expectedQuality).toBeGreaterThanOrEqual(second.expectedQuality);
    expect(new Set([first.model, second.model, third.model]).size).toBe(3);
    // Only weak models left for a hard task: the strongest of them, marked as not enough.
    const weak = router.choose({ surface: "chat", text: "Granska säkerheten i autentiseringen och krypteringen", review: true }, FIVE.filter((m) => m.model.includes("luna") || m.model.includes("haiku")))!;
    expect(weak.sufficient).toBe(false);
    expect(explainChoice(weak)).toMatch(/strongest available/);
  });

  it("keeps the reasoning level an escalation reached, and keeps within the budget", () => {
    const router = new IntelligentRouter();
    expect(router.choose({ surface: "chat", text: "Hej" }, FIVE.filter((m) => m.model === "gpt-6-luna"), { minEffort: "high" })!.effort).toBe("high");
    const cheapOnly = router.choose({ surface: "chat", text: "Skriv en uppsats om Rom" }, FIVE, { budgetMicros: 600 })!;
    expect(cheapOnly.estimatedCostMicros!).toBeLessThanOrEqual(600);
    expect(router.choose({ surface: "chat", text: "Hej" }, FIVE, { budgetMicros: 1 })).toBeNull();
  });

  it("needs the abilities the task needs (a PDF leaves out a model that cannot read PDFs)", () => {
    const router = new IntelligentRouter();
    const ranked = router.rank({ surface: "chat", text: "Sammanfatta PDF:en", requiredAbilities: ["pdf"] }, FIVE);
    expect(ranked.some((r) => r.model === "gpt-5.6-terra")).toBe(false);
  });

  it("counts a call that worked apart from a result that held up, and only verified results move the choice", () => {
    const router = new IntelligentRouter();
    const task = { surface: "tool-engine" as const, text: "Fix the failing test in utils.ts", agentic: true };
    const first = router.choose(task, FIVE)!;
    // Five calls that worked, whose results were then rejected by the tests.
    for (let i = 0; i < 5; i++) router.record({ provider: "orqestra-ai", model: first.model, task, passed: true, verified: false, costMicros: 100, elapsedMs: 1000 });
    const stats = router.telemetry.profile("orqestra-ai", first.model, "test")!;
    expect(stats).toMatchObject({ samples: 5, passRate: 1, verifiedSamples: 5, verifiedPassRate: 0, qualityRejections: 5 });
    expect(router.choose(task, FIVE)!.model).not.toBe(first.model);
    // Unchecked results change nothing.
    const other = new IntelligentRouter();
    for (let i = 0; i < 5; i++) other.record({ provider: "orqestra-ai", model: first.model, task, passed: true, verified: null });
    expect(other.choose(task, FIVE)!.model).toBe(first.model);
    expect(other.telemetry.profile("orqestra-ai", first.model, "test")).toMatchObject({ verifiedSamples: 0, verifiedPassRate: null });
  });

  it("reads version 1 outcome files without counting their rejections as verified quality", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orqestra-router-"));
    dirs.push(dir);
    const file = path.join(dir, "routing.json");
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [{ provider: "p", model: "m", taskType: "chat", need: "light", calls: 4, passed: 2, failed: 2, qualityRejected: 2, retryCount: 0, costMicros: 0, costSamples: 0, elapsedMs: 0, elapsedSamples: 0, updatedAt: 1 }] }));
    expect(new RoutingTelemetry(file).profile("p", "m", "chat")).toMatchObject({ samples: 4, passRate: 0.5, verifiedSamples: 0, verifiedPassRate: null });
  });
});

describe("complexity assessment in any language and subject", () => {
  const chat = (text: string) => assessTask({ surface: "chat", text, message: text });

  it("reads Swedish compounds and inflections as well as the same request in English", () => {
    const sv = chat("Härled Eulers knäckningsformel från differentialekvationen för en balk. Förklara varje steg och samtliga variabler.");
    const en = chat("Derive the Euler buckling load from the beam differential equation. Explain every step and all variables.");
    for (const a of [sv, en]) {
      expect(a.taskType).toBe("analysis");
      expect(a.need).toBe("strong");
      expect(a.certainty).toBe("clear");
      expect(a.reasons).toContain("a complete, step-by-step answer asked for");
    }
    expect(sv.score).toBe(en.score);
  });

  it("finds the kind of reasoning, not named topics: another subject scores the same way", () => {
    const other = chat("Beräkna tröghetsmomentet för ett rektangulärt tvärsnitt med bredd b och höjd h och förklara varje steg.");
    expect(other.need).toBe("strong");
    expect(chat("Vilken sannolikhetsfördelning beskriver antalet kunder per minut?").taskType).toBe("analysis");
  });

  it("keeps small talk and simple questions light, and sure of it", () => {
    for (const text of ["Hej.", "Tack så mycket!", "Vad är huvudstaden i Australien?", "Ge mig ett recept på pannkakor."]) {
      expect(chat(text)).toMatchObject({ need: "light", certainty: "clear", complexity: 1 });
    }
    // A percentage is light work for a small model: one word for calculating does not count twice.
    expect(chat("Beräkna hur mycket 17 % av 2 340 kr är.").need).not.toBe("strong");
  });

  it("is unsure where the words do not settle it, so a quick check may judge", () => {
    expect(chat("Hur fungerar en hashtabell och vad är tidskomplexiteten för uppslag?").certainty).toBe("uncertain");
    expect(chat("Lös ekvationen x^2 - 5x + 6 = 0.").certainty).toBe("uncertain");
  });

  it("only the message itself counts, not earlier turns given for context", () => {
    const a = assessTask({ surface: "chat", text: "Härled formeln steg för steg.\nTack!", message: "Tack!" });
    expect(a.certainty).toBe("clear");
    expect(a.reasons).not.toContain("a complete, step-by-step answer asked for");
  });

  it("uses a quick check's rating for an uncertain task: up as far as it judges, down at most one step", () => {
    const rules = chat("Hur fungerar en hashtabell och vad är tidskomplexiteten för uppslag?");
    const hard = adviseAssessment(rules, { level: 4, why: "algorithm analysis", model: "claude-haiku-5-5", costMicros: 40 });
    expect(hard).toMatchObject({ need: "strong", complexity: 4, advice: { level: 4, why: "algorithm analysis" } });
    expect(hard.reasons.at(-1)).toBe("judged hard by a quick check");
    const quadratic = chat("Lös ekvationen x^2 - 5x + 6 = 0.");
    const easy = adviseAssessment(quadratic, { level: 2, why: "a standard quadratic" });
    expect(easy.score).toBe(quadratic.score - 1);
    expect(easy.need).toBe("standard");
    // No advice: the rules alone.
    expect(adviseAssessment(rules, null)).toMatchObject({ score: rules.score, need: rules.need, advice: null });
  });

  it("chooses with an assessment made already", () => {
    const router = new IntelligentRouter();
    const candidates: RoutingCandidate[] = [
      { provider: "p", model: "small", tier: "light", inputPrice: 1, outputPrice: 5 },
      { provider: "p", model: "large", tier: "strong", inputPrice: 3, outputPrice: 15 },
    ];
    const task = { surface: "chat" as const, text: "Hur fungerar en hashtabell?", message: "Hur fungerar en hashtabell?" };
    expect(router.choose(task, candidates)?.model).toBe("small");
    const advised = adviseAssessment(assessTask(task), { level: 5, why: "very hard" });
    expect(router.choose(task, candidates, { assessment: advised })?.model).toBe("large");
  });
});

describe("the conversation's part in a chat assessment", () => {
  const history = "Dimensionera axeln: beräkna böjspänning och vridspänning, härled säkerhetsfaktorn mot utmattning steg för steg.";
  const chat = (message: string) => assessTask({ surface: "chat", text: `${history}\n${message}`, message });
  it("judges a message that stands on its own by itself, so a quick question after hard work stays quick", () => {
    expect(chat("Vad är 7 · 8?")).toMatchObject({ need: "light", requiredQuality: 2.5 });
  });
  it("judges a message that leans on the conversation with it", () => {
    expect(chat("Fortsätt med nästa steg").need).toBe("strong");
    expect(chat("Gör samma sak för den andra axeln").need).toBe("strong");
    expect(chat("Varför?").need).toBe("strong");
  });
});

 describe("proof and visual follow-ups",()=>{
  it("keeps a proof or derivation at strong quality even with a cheap advisor",()=>{
    for (const text of ["bevis pythagaros sats","härled beviset","prove the theorem"]) {
      const a=assessTask({surface:"chat",text,message:text});
      expect(a.need).toBe("strong");expect(a.score).toBeGreaterThanOrEqual(2.5);
      expect(adviseAssessment(a,{level:1,why:"simple"}).need).toBe("strong");
    }
  });
  it("does not select low effort for a visual explanation when medium is available",()=>{
    const r=new IntelligentRouter();const choice=r.choose({surface:"chat",text:"använd visualisering också",message:"använd visualisering också"},[{provider:"p",model:"gpt-6-luna",tier:"standard",efforts:["low","medium","high"]}]);
    expect(choice?.effort).toBeDefined();expect(choice?.effort).not.toBe("low");
  });
});

describe("quality-first commercial routing", () => {
  const router = new IntelligentRouter();
  it("uses the lowest sufficient effort for a free model on a simple question", () => {
    const choice = router.choose({ surface: "chat", text: "Vad är huvudstaden i Sverige?", qualityFirst: true }, [
      { provider: "conn_orqestraai", model: "groq-gpt-oss-120b", efforts: ["low", "medium", "high"], inputPrice: 0, outputPrice: 0 },
    ]);
    expect(choice?.effort).toBe("low");
  });
  it("does not mistake a free model for a premium expert merely because it costs nothing", () => {
    const choice = router.choose({ surface: "chat", text: "Härled differentialekvationen och bevisa resultatet steg för steg.", qualityFirst: true }, [
      { provider: "conn_orqestraai", model: "groq-gpt-oss-120b", efforts: ["low", "medium", "high"], inputPrice: 0, outputPrice: 0 },
      { provider: "conn_orqestraai", model: "gpt-6.2-sol", efforts: ["low", "medium", "high", "xhigh"], inputPrice: 2, outputPrice: 10 },
    ]);
    expect(choice?.model).toBe("gpt-6.2-sol");
    expect(["high", "xhigh"]).toContain(choice?.effort);
    expect(choice?.requiredQuality).toBeGreaterThanOrEqual(4.5);
  });
});

describe("trial models", () => {
  it("never chooses the Cohere trial on its own, even when it is free and alone", () => {
    const router = new IntelligentRouter();
    const cohere: RoutingCandidate = { provider: "orqestra", model: "command-a-plus-05-2026", tier: "standard", inputPrice: 0, outputPrice: 0 };
    const gemini: RoutingCandidate = { provider: "orqestra", model: "gemini-3.5-flash-lite", tier: "light", inputPrice: 0.1, outputPrice: 0.4 };
    expect(router.choose({ surface: "chat", text: "Skriv ett kort mejl" }, [cohere, gemini])?.model).toBe("gemini-3.5-flash-lite");
    expect(router.choose({ surface: "chat", text: "Skriv ett kort mejl" }, [cohere])).toBeNull();
  });
});

describe("frontier models and data rules", () => {
  const fable = { provider: "orqestra-ai", model: "claude-fable-5-2", efforts: ["low", "medium", "high", "xhigh", "max"], abilities: ["tools", "vision", "pdf"], inputPrice: 8, outputPrice: 40, retentionDays: 30 };
  const luna = { provider: "orqestra-ai", model: "gpt-6-luna", efforts: ["low", "medium", "high"], abilities: ["tools", "vision", "pdf"], inputPrice: 0.1, outputPrice: 0.5 };
  it("leaves Claude Fable out below complexity 5, and in at it (repeated failures count)", () => {
    const router = new IntelligentRouter();
    const plain = { surface: "tool-engine" as const, text: "Write a function that adds two numbers." };
    expect(router.rank(plain, [fable, luna]).map((o) => o.model)).toEqual(expect.not.arrayContaining(["claude-fable-5-2"]));
    expect(router.rank({ ...plain, explicitNeed: "strong" }, [fable]).length).toBe(0);
    expect(router.rank({ ...plain, explicitNeed: "strong", retryLevel: 1 }, [fable])[0]?.model).toBe("claude-fable-5-2");
  });
  it("never offers it when the budget does not cover it", () => {
    const router = new IntelligentRouter();
    const hard = { surface: "tool-engine" as const, text: "x", explicitNeed: "strong" as const, retryLevel: 2 };
    expect(router.rank(hard, [fable])[0]?.model).toBe("claude-fable-5-2");
    expect(router.rank(hard, [fable], { budgetMicros: 1 })).toHaveLength(0);
  });
  it("leaves out models that keep requests when the data rules forbid retention", () => {
    const router = new IntelligentRouter();
    const hard = { surface: "tool-engine" as const, text: "x", explicitNeed: "strong" as const, retryLevel: 2 };
    expect(router.rank(hard, [fable, luna], { noRetention: true }).map((o) => o.model)).toEqual(expect.not.arrayContaining(["claude-fable-5-2"]));
    expect(router.rank(hard, [fable, luna], { noRetention: true }).length).toBeGreaterThan(0);
  });
});

// A website, app or game with a high quality bar is complex work: a strong model plans it and the team builds it, not
// a light model alone. Small edits and plain questions stay light.
describe("product builds", () => {
  const chat = (message: string) => assessTask({ surface: "chat", message, text: message });
  it.each([
    "skapa istället ett riktigt bra hemsida i klass med ett ai tech bolag",
    "mer så massa coola animationer, i klass med stripe",
    "Bygg en snygg webbsida för mitt café med meny och bokning",
    "build a landing page like Linear with great animations",
  ])("an ambitious build is strong and clear: %s", (message) => {
    const a = chat(message);
    expect(a.taskType).toBe("code");
    expect(a.need).toBe("strong");
    expect(a.certainty).toBe("clear");
    expect(a.reasons).toContain("a high quality bar");
  });
  it("a plain build is strong too", () => {
    expect(chat("gör ett spel i webbläsaren").need).toBe("strong");
    expect(chat("skapa en hemsida för min förening").need).toBe("strong");
  });
  it.each([
    "Ändra färgen på knappen på hemsidan",
    "make the heading bigger in the app",
    "vad är en bra hemsida för recept?",
  ])("an edit or a question is not a build: %s", (message) => {
    expect(chat(message).need).toBe("light");
  });
  it("a team task that builds an ambitious page gets a strong model", () => {
    const a = assessTask({ surface: "team", text: "Hero section with lots of animations\nBuild a polished landing page\nindex.html" });
    expect(a.need).toBe("strong");
  });
});

describe("planning effort floor, for every AI company", () => {
  const RACE = "Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera racingbanor, datorstyrda motståndare och en professionell huvudmeny.";
  const MEDIUM = "Bygg en enkel att-göra-app med React";
  const SMALL = "Lägg till en knapp som exporterar listan som CSV.";
  const QUESTION = "Vad är huvudstaden i Norge?";
  const E = ["low", "medium", "high", "xhigh"];
  // Codex-like candidates: subscription models (no prices), every level from low to xhigh.
  const codex: RoutingCandidate[] = ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-luna"].map((model) => ({ provider: "codex", model, efforts: E }));
  const plan = (text: string) => ({ surface: "chat" as const, text, message: text, discovery: true, planning: true });
  const router = () => new IntelligentRouter(new RoutingTelemetry());

  it("the floor follows the assessment: none below 2, high from 2, xhigh from the frontier score or a 5 of 5 rating", () => {
    expect(planningEffortFloor({ score: 1.5 })).toBeNull();
    expect(planningEffortFloor({ score: 2 })).toBe("high");
    expect(planningEffortFloor({ score: 3.4 })).toBe("high");
    expect(planningEffortFloor({ score: 3.5 })).toBe("xhigh");
    expect(planningEffortFloor({ score: 3, advice: { level: 5, why: "very hard" } })).toBe("xhigh");
  });

  it("a level is raised to the floor, or to the model's highest level, and never lowered", () => {
    expect(planningEffort(E, "xhigh", "low")).toBe("xhigh");
    expect(planningEffort(["low", "medium", "high"], "xhigh", "low")).toBe("high");
    expect(planningEffort(["low", "medium"], "high", null)).toBe("medium");
    expect(planningEffort([], "xhigh", null)).toBeNull();
    expect(planningEffort(undefined, "high", "medium")).toBe("medium");
    expect(planningEffort(E, "high", "xhigh")).toBe("xhigh");
    expect(planningEffort(E, null, "low")).toBe("low");
  });

  it("plans an ambitious build (the racing game) at xhigh; the same message as a reply reasons at the strong-work level", () => {
    expect(assessTask(plan(RACE)).score).toBeGreaterThanOrEqual(FRONTIER_SCORE);
    expect(router().choose(plan(RACE), codex)?.effort).toBe("xhigh");
    const reply = { surface: "chat" as const, text: RACE, message: RACE, discovery: true };
    expect(router().choose(reply, codex)?.effort).toBe("high");
  });

  it("plans a medium build at high", () => {
    const score = assessTask(plan(MEDIUM)).score;
    expect(score).toBeGreaterThanOrEqual(2);
    expect(score).toBeLessThan(FRONTIER_SCORE);
    expect(router().choose(plan(MEDIUM), codex)?.effort).toBe("high");
  });

  it("a small change or a quick question keeps a low level when planned", () => {
    expect(router().choose(plan(SMALL), codex)?.effort).toBe("low");
    expect(["low", "medium"]).toContain(router().choose(plan(QUESTION), codex)?.effort);
  });

  it("a model whose highest level is high plans the racing game at high; a model without levels keeps none", () => {
    expect(router().choose(plan(RACE), [{ provider: "claude", model: "claude-opus-5-5", efforts: ["low", "medium", "high"] }])?.effort).toBe("high");
    expect(router().choose(plan(RACE), [{ provider: "gemini", model: "gemini-default", efforts: [] }])?.effort).toBeNull();
  });

  it("a cheaper model capped below the floor does not undercut a model that reaches it", () => {
    const claude: RoutingCandidate[] = [
      { provider: "claude", model: "claude-opus-5-5", efforts: ["low", "medium", "high", "xhigh", "max"] },
      { provider: "claude", model: "claude-sonnet-5-5", efforts: ["low", "medium", "high"] },
    ];
    expect(router().choose(plan(RACE), claude)).toMatchObject({ model: "claude-opus-5-5", effort: "xhigh" });
  });
});

// G3 and G4 (docs/ai-arkitektur-rotorsaker.md): the quality a task needs keeps growing with its difficulty instead of
// stopping at 4.6, strong work reasons at least at high on every AI (subscriptions included), and Claude's models are
// ranked by what they can do, with levels of their own.
describe("quality first for strong work, and Claude ranked fairly", () => {
  const E = ["low", "medium", "high", "xhigh", "max"];
  const codex: RoutingCandidate[] = ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-luna"].map((model) => ({ provider: "codex", model, efforts: E.slice(0, 4), tier: modelTier(model), strengths: ["code", "test", "security", "data"] }));
  const claude: RoutingCandidate[] = ["opus", "sonnet", "haiku"].map((model) => ({ provider: "claude", model, efforts: E, tier: modelTier(model), strengths: ["chat", "writing", "research", "design", "security", "code"] }));
  const router = () => new IntelligentRouter(new RoutingTelemetry());
  const RACE = "Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera racingbanor, datorstyrda motståndare och en professionell huvudmeny.";
  const chat = (text: string) => ({ surface: "chat" as const, text, message: text });

  it("the quality needed grows with the score, past the old 4.6", () => {
    expect([0, 1, 2, 2.5, 3, 3.5, 5].map(qualityForScore)).toEqual([2.5, 3.3, 4.1, 4.5, 4.8, 4.9, 4.9]);
    expect(assessTask({ ...chat(RACE), discovery: true }).requiredQuality).toBe(4.9);
    expect(adviseAssessment(assessTask(chat("Förklara skillnaden mellan två saker")), { level: 5, why: "" }).requiredQuality).toBe(4.8);
  });

  it("strong work reasons at least at high on a subscription; ordinary work may use medium; simple work stays cheap", () => {
    expect(strongWorkEffort(1.5)).toBeNull();
    expect(strongWorkEffort(2)).toBe("medium");
    expect(strongWorkEffort(3)).toBe("high");
    const build = router().choose({ ...chat(RACE), discovery: true }, [...codex, ...claude])!;
    expect(["high", "xhigh", "max"]).toContain(build.effort);
    expect(build.expectedQuality).toBeGreaterThanOrEqual(4.9);
    // A quick question and a small edit keep the light model at its cheapest level.
    for (const text of ["Vad är huvudstaden i Norge?", "Hej!", "Byt namn på knappen till Spara"]) {
      const quick = router().choose(chat(text), [...codex, ...claude])!;
      expect(quick.model, text).toMatch(/luna|haiku/);
      expect(quick.effort, text).toBe("low");
    }
  });

  it("a judging step keeps every level (judgeOnly)", () => {
    const task = { ...chat(RACE), discovery: true };
    expect(router().rank(task, codex).some((o) => o.effort === "medium")).toBe(false);
    expect(router().rank(task, codex, { judgeOnly: true }).some((o) => o.effort === "medium")).toBe(true);
  });

  it("Claude Code's Opus has a real profile and levels: it reaches the ambitious bar and gets a level from the planning floor", () => {
    expect(profileOf("opus")?.name).toBe("Claude Opus");
    expect(modelTier("opus")).toBe("strong");
    // Sonnet and Haiku keep their price classes by name.
    expect([modelTier("sonnet"), modelTier("haiku")]).toEqual(["standard", "light"]);
    const plan = router().choose({ ...chat(RACE), discovery: true, planning: true }, claude)!;
    expect(plan).toMatchObject({ provider: "claude", model: "opus", sufficient: true });
    expect(plan.effort).toBe("xhigh");
    const build = router().choose({ ...chat(RACE), discovery: true }, claude)!;
    expect(build.model).toBe("opus");
    expect(build.effort).not.toBeNull();
    // With both tools, an ambitious build is a fair contest: Opus is good enough to win it, not ruled out by its name.
    expect(router().rank({ ...chat(RACE), discovery: true, planning: true }, [...codex, ...claude]).filter((o) => o.sufficient).some((o) => o.model === "opus")).toBe(true);
  });
});
