import { describe, expect, it } from "vitest";
import { hasInlineVisual, inlineVisualRequest, presentationLabel, presentationNeed, productWork, VISUAL_IN_PROJECT, visualFormat, visualProblem, withoutVisualPlan } from "./visual-format";
import { buildPrompt, PLAN_FORMAT, PLAN_NEEDED } from "./providers/history";

describe("presentationNeed", () => {
  it("asks for nothing visual in a plain question", () => {
    expect(presentationNeed("Vad är 7 · 8?")).toEqual([]);
    expect(presentationNeed("Skriv ett mejl till min chef om ledighet i juli.")).toEqual([]);
    expect(presentationNeed("What is the capital of France?")).toEqual([]);
  });
  it("reads a function with parameters as an interactive graph", () => {
    expect(presentationNeed("Hur påverkar parametern a funktionen y = a·sin(x)?")).toEqual(["plot"]);
    expect(presentationNeed("Plot the function f(x) = x^2 - 3x")).toContain("plot");
  });
  it("reads a surface as a rotatable 3D plot", () => {
    expect(presentationNeed("Visualisera ytan z = sin(x)·cos(y) i 3D")).toContain("plot3d");
  });
  it("reads data to compare as a chart", () => {
    expect(presentationNeed("Gör ett stapeldiagram över försäljningen per år")).toContain("chart");
    expect(presentationNeed("Rita 12, 15, 19, 23 och 30 som en graf")).toContain("chart");
  });
  it("reads a process as a flowchart and a physical situation as a figure", () => {
    expect(presentationNeed("Förklara processen för en pull request med ett flödesschema")).toContain("diagram");
    expect(presentationNeed("Rita ett frikroppsdiagram för en låda på ett lutande plan")).toContain("figure");
  });
});

describe("visualFormat", () => {
  it("is empty without kinds, and only describes the asked kinds", () => {
    expect(visualFormat([])).toBe("");
    const plot = visualFormat(["plot"]);
    expect(plot).toContain("```plot");
    expect(plot).not.toContain("```mermaid");
    expect(plot).toContain("never as decoration");
    const both = visualFormat(["diagram", "chart"]);
    expect(both.indexOf("```chart")).toBeLessThan(both.indexOf("```mermaid"));
  });
  it("gives examples that are valid JSON", () => {
    const text = visualFormat(["plot", "plot3d", "chart"]);
    const blocks = [...text.matchAll(/```(plot|plot3d|chart)\n(.*)\n```/g)];
    expect(blocks).toHaveLength(3);
    for (const b of blocks) expect(() => JSON.parse(b[2] ?? "")).not.toThrow();
  });
});

describe("presentationLabel", () => {
  it("names what was asked for, or nothing", () => {
    expect(presentationLabel([])).toBeNull();
    expect(presentationLabel(["chart", "plot"])).toBe("text + interactive graph or chart");
  });
});

 describe("inline visual follow-ups",()=>{
  it("recognises Swedish visualisation requests and typos without creating products",()=>{
    for (const text of ["använd visualisering också","alltså generera bidler för att visualiser det","generate images of the proof"]) {
      expect(presentationNeed(text)).toContain("figure");expect(inlineVisualRequest(text)).toBe(true);
    }
    expect(inlineVisualRequest("Build a website with a diagram")).toBe(false);
    expect(inlineVisualRequest("Skapa en rapport med bilder")).toBe(false);
    // Swedish words that start with å, ä or ö: a picture asked for is drawn in the chat, a change to the project is not.
    expect(inlineVisualRequest("Åskådliggör hur temperaturen ökar med höjden")).toBe(true);
    expect(inlineVisualRequest("Ändra diagrammet i projektet så att det visar mars")).toBe(false);
    expect(visualFormat(["figure"])).toContain("emit at least one matching block");
  });
});

 describe("inline visual completion",()=>{
  it("recognises actual closed blocks, not prose, partial markup or plans",()=>{
    const figure="```figure\n<svg viewBox=\"0 0 20 20\"><rect width=\"10\" height=\"10\"/></svg>\n```";
    expect(hasInlineVisual(figure,["figure"])).toBe(true);
    expect(hasInlineVisual("You can draw a square.",["figure"])).toBe(false);
    expect(hasInlineVisual(figure.slice(0,-3),["figure"])).toBe(false);
    expect(hasInlineVisual("<orqestra-plan>{}</orqestra-plan>"+figure,["figure"])).toBe(false);
    expect(withoutVisualPlan("Explanation\n<orqestra-plan>{}</orqestra-plan>")).toBe("Explanation");
    expect(withoutVisualPlan("<orqestra-plan-needed/>")).toBe("");
  });
});

describe("inline visual intent", () => {
  it("draws a mathematical surface natively in 3D", () => {
    const text = "Skapa en interaktiv roterbar 3D-yta för z = sin(x) · cos(y)";
    expect(inlineVisualRequest(text)).toBe(true);
    expect(presentationNeed(text)).toEqual(["plot3d"]);
  });
  it("draws a graph with sliders as a plot", () => {
    const text = "Skapa en interaktiv graf för ränta på ränta med reglage";
    expect(inlineVisualRequest(text)).toBe(true);
    expect(presentationNeed(text)).toContain("plot");
  });
  it("leaves software, files and team or project work alone", () => {
    for (const text of ["Bygg en app med en 3D-graf", "Skapa en webbsida med en graf", "Create a graph in a file", "Bygg en 3D-yta med teamet", "Uppdatera projektet och skapa en graf"]) {
      expect(inlineVisualRequest(text), text).toBe(false);
    }
  });
});

// Work package D (deep audit, 27 December 2026): "build a 3D game" became a rotatable surface in the chat. "3d" and
// "interaktiv" read as a request to see something, "spel" was not a product, so the Manager got no plan instruction,
// only the plot3d form, and a reply without the block was sent back to draw it ("Do not write a plan").
describe("a game or an app to build is work for the team, never a visual in the chat", () => {
  const BUILDS = [
    "Bygg ett 3D-spel där två spelare skjuter på varandra",
    "Skapa ett 3D shooter spel som vi kan spela tillsammans",
    "gör spelet i 3d istället för 2d",
    "Gör spelet interaktivt med kontroller för att röra sig",
    "Bygg en 3D-shooter med multiplayer",
    "Build a 3D shooter game we can play together",
    "Make the game 3D",
    "Create an interactive game where you shoot targets",
    "Gör appen interaktiv",
  ];
  it("is product work, with no inline visual and no visual form", () => {
    for (const text of BUILDS) {
      expect(productWork(text), text).toBe(true);
      expect(inlineVisualRequest(text), text).toBe(false);
      expect(presentationNeed(text), text).toEqual([]);
    }
  });
  it("gives the Manager the plan instruction and no visual blocks", () => {
    const team = [{ name: "Bob", role: "Builder", ready: true }];
    const text = BUILDS[0]!;
    const prompt = buildPrompt([], text, team, null, "auto", [], undefined, false, { visual: presentationNeed(text) });
    expect(prompt).toContain(PLAN_FORMAT);
    expect(prompt).toContain("When the user wants something built or written as files");
    expect(prompt).not.toContain("Do not turn a visual");
    expect(prompt).not.toContain("Visuals: the app can draw");
  });
  it("still draws a visual that is about a game, and a surface or graph asked for by itself", () => {
    expect(presentationNeed("Gör en graf av spelets poäng: 12, 15, 19, 23 och 30")).toEqual(["chart"]);
    expect(inlineVisualRequest("Make a chart of the game's scores 12, 15, 19, 23, 30")).toBe(true);
    expect(inlineVisualRequest("Visualize the prisoner's dilemma in game theory")).toBe(true);
    expect(inlineVisualRequest("Rita ett flödesschema över hur appen fungerar")).toBe(true);
    expect(presentationNeed("Skapa en roterbar 3D-yta för z = sin(x)·cos(y)")).toEqual(["plot3d"]);
    expect(productWork("Visualisera sin(x) med ett reglage för amplituden")).toBe(false);
  });
});

// Regression: Llama 3.3 70B said interactive graphs were unsupported and wrote an internal plan block instead.
describe("visual intent without the word graph", () => {
  const PROMPT = "Visa hur 100 000 kr växer med ränta på ränta under 30 år. Lägg till interaktiva reglage för avkastning och månadssparande.";
  it("reads the compound interest prompt as an inline interactive graph", () => {
    expect(inlineVisualRequest(PROMPT)).toBe(true);
    expect(presentationNeed(PROMPT)).toEqual(["plot"]);
    expect(visualFormat(presentationNeed(PROMPT))).toMatch(/Sliders and interactive graphs ARE supported/);
  });
  it("is general: other quantities that change, sliders or controls", () => {
    expect(presentationNeed("Show how a population grows over 50 years with a slider for the birth rate.")).toContain("plot");
    expect(presentationNeed("Gör en interaktiv modell av hur ett lån betalas av, med reglage för räntan.")).toContain("plot");
    expect(presentationNeed("Visa hur temperaturen förändras under dygnet.")).toContain("plot");
    expect(inlineVisualRequest("Show me how to change my password")).toBe(false);
    expect(presentationNeed("Vad är ränta på ränta?")).toEqual([]);
  });
});

describe("a visual that can actually be drawn", () => {
  const block = (lang: string, body: unknown) => `Text.\n\n\`\`\`${lang}\n${typeof body === "string" ? body : JSON.stringify(body)}\n\`\`\``;
  const good = { x: [0, 30], functions: [{ expr: "100000*(1+r/100)^x + m*12*((1+r/100)^x-1)/(r/100)" }], params: [{ name: "r", min: 1, max: 15 }, { name: "m", min: 0, max: 10000 }] };
  it("accepts a plot whose formulas use only x and its sliders", () => {
    expect(visualProblem(block("plot", good), ["plot"])).toBeNull();
  });
  it("rejects broken JSON, unknown names, plan tags and the wrong kind", () => {
    expect(visualProblem(block("plot", '{"functions": [{"expr": "x"}'), ["plot"])).toMatch(/not valid JSON/);
    expect(visualProblem(block("plot", { ...good, params: [{ name: "r", min: 1, max: 15 }] }), ["plot"])).toMatch(/"m"/);
    expect(visualProblem(block("plot", { functions: [{ expr: "sin(x" }] }), ["plot"])).toMatch(/parentheses/);
    expect(visualProblem(block("plot", { functions: [{ expr: "eval(x)" }] }), ["plot"])).toMatch(/"eval"/);
    expect(visualProblem("<escape><orqestra-plan>{\"tasks\": [}</orqestra-plan></escape>", ["plot"])).toMatch(/plan/);
    expect(visualProblem(block("chart", { x: ["a"], series: [{ y: [1] }] }), ["plot"])).toMatch(/plot/);
    expect(visualProblem("Interactive graphs are not supported in chat.", ["plot"])).toMatch(/no visual block/);
  });
  it("never shows plan tags, escape wrappers or broken blocks to the person", () => {
    const shown = withoutVisualPlan("Här är svaret.\n<escape><orqestra-plan>{\"goal\": \"x\", }</orqestra-plan></escape>\n```plot\n{\"functions\": [\n```");
    expect(shown).toBe("Här är svaret.");
    expect(withoutVisualPlan(block("plot", good))).toContain("```plot");
  });
});

describe("motion in time is drawn as curves", () => {
  it("the damped pendulum's three cases get a plot as well as a figure", async () => {
    const { presentationNeed } = await import("./visual-format.js");
    const kinds = presentationNeed("Härled differentialekvationen för en dämpad pendel och förklara skillnaden mellan underkritisk, kritisk och överkritisk dämpning. Visualisera samtliga tre fall.");
    expect(kinds).toContain("plot");
    expect(kinds).toContain("figure");
    expect(presentationNeed("Förklara vad en pendel är")).not.toContain("plot");
  });
});

// Philip, 30 December 2026: the follow-up in the "Nordisk vildmark" project ("Lägg till ett stridssystem … Förbättra
// samtidigt grafiken") was answered "The requested visualization could not be completed." and nothing was built. The
// words guessed a graph ("grafiken"); in a project the guess no longer takes the planning away, the Manager decides.
describe("in a project, words that look like a request to see something leave the decision to the Manager", () => {
  const team = [{ name: "Bob", role: "Builder", ready: true }];
  const prompt = (text: string, withTeam = true) => buildPrompt([], text, withTeam ? team : undefined, null, "auto", [], undefined, false, { visual: presentationNeed(text) });
  // Messages a word list reads as a picture, though each is a change to a game: measured on 30 December 2026.
  const changes = [
    "Lägg till ett stridssystem, datorstyrda motståndare, hälsa, ammunition och en poängtavla. Förbättra samtidigt grafiken avsevärt. Behåll alla befintliga funktioner.",
    "Gör figuren snabbare när den hoppar",
    "Gör ytan på sjön blankare",
    "Rita om bakgrunden",
    "Make the graphics better",
  ];
  it("keeps the planning and says how to choose, for each message", () => {
    for (const text of changes) {
      const p = prompt(text);
      // Planning straight away, or the light way: the Manager answers that it needs to plan, and the app asks again.
      expect(p.includes("When the user wants something built or written as files") || p.includes(PLAN_NEEDED), text).toBe(true);
      if (presentationNeed(text).length) expect(p, text).toContain(VISUAL_IN_PROJECT);
    }
  });
  it("still offers to draw it, so a chart asked for in a project is drawn", () => {
    const p = prompt("Gör en graf av poängen: 12, 15, 19, 23 och 30");
    expect(p).toContain("Visuals: the app can draw");
    expect(p).toContain(VISUAL_IN_PROJECT);
  });
  it("outside a project there is no team to plan for, and nothing about one", () => {
    const p = prompt("Rita en graf av y = x^2", false);
    expect(p).toContain("Visuals: the app can draw");
    expect(p).not.toContain(VISUAL_IN_PROJECT);
  });
});
