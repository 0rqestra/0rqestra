import { describe, expect, it } from "vitest";
import { buildIntent, presentationNeed, inlineVisualRequest, productWork } from "./visual-format";

// The exact prompt from Philip's test on Windows (1 January 2027): it stayed in Chats and was drawn as a 3D graph.
const RACING = "Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera racingbanor, datorstyrda motståndare och en professionell huvudmeny.";

describe("buildIntent: a product to build, whatever it is", () => {
  it("the racing prompt is a product, never a 3D visual", () => {
    expect(buildIntent(RACING).build).toBe(true);
    expect(productWork(RACING)).toBe(true);
    expect(presentationNeed(RACING)).toEqual([]);
    expect(inlineVisualRequest(RACING)).toBe(false);
  });

  it.each([
    "Skapa ett plattformsspel med tre nivåer",
    "Bygg en webbshop för kläder",
    "Skapa en bokningssida för min frisörsalong",
    "Gör ett schackprogram",
    "Skapa en 3D-flygsimulator",
    "Bygg ett CRM för mitt företag",
    "Skapa en landningssida för min podcast",
    "Kan du bygga en todo-app åt mig?",
    "Build a multiplayer racing game in 3D",
    "Make a Discord bot that posts the weather",
    "Create a dashboard for our sales numbers with login",
    "Jag vill ha en app där man loggar sina träningspass",
    "Utveckla ett verktyg som döper om bilder",
    "Skapa något med inloggning, kundvagn och betalning",
  ])("builds: %s", (text) => {
    expect(buildIntent(text).build).toBe(true);
    expect(presentationNeed(text)).toEqual([]);
  });

  it.each([
    "Skapa en interaktiv 3D-yta för z = sin(x)*cos(y)",
    "Rita en graf av y = x^2",
    "Gör ett diagram över spelets poäng per nivå",
    "Visualisera solsystemet i 3D",
    "Hur bygger man ett racingspel?",
    "Vad är ett CRM-system?",
    "Förklara hur en webbshop fungerar",
    "Skriv ett mejl till min chef",
    "Vad betyder knappen Publish?",
  ])("answers: %s", (text) => {
    expect(buildIntent(text).build).toBe(false);
  });

  it("the 3D surface is still drawn in the chat", () => {
    expect(presentationNeed("Skapa en interaktiv 3D-yta för z = sin(x)*cos(y)")).toEqual(["plot3d"]);
  });

  it("a follow-up changes what the conversation is building", () => {
    const history = [{ role: "user", text: RACING }, { role: "assistant", text: "Here is the plan." }];
    expect(buildIntent("Lägg till en bana i öknen", { history }).build).toBe(true);
    expect(buildIntent("Gör det snyggare", { history }).build).toBe(true);
    expect(buildIntent("bygg det nu", { history: [{ role: "user", text: "Jag funderar på en app för padelbokningar" }, { role: "assistant", text: "Bra idé!" }] }).build).toBe(false);
    expect(buildIntent("bygg det nu", { history: [{ role: "user", text: "Skapa en app för padelbokningar" }, { role: "assistant", text: "Vill du ha inloggning?" }] }).build).toBe(true);
    expect(buildIntent("Lägg till en karta", { inProject: true }).build).toBe(true);
    // Without anything being built, a change is an ordinary answer.
    expect(buildIntent("Lägg till en mening om vädret").build).toBe(false);
    expect(buildIntent("Vad är skillnaden mellan banorna?", { history }).build).toBe(false);
  });
});
