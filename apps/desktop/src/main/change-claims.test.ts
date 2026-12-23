import { describe, expect, it } from "vitest";
import { claimsChange, NOT_THIS_REPLY, NOTHING_BUILT, withChangeNote } from "./change-claims.js";

const none = { history: [], shared: false };
const ran = { ...none, coordination: { runs: [{ status: "done", tasks: [{ id: "t1", title: "Page", role: "Developer", status: "done", files: ["index.html"] }] }] } };

describe("a chat reply that says files were changed", () => {
  it.each([
    "Klart! Jag har uppdaterat index.html och lagt till kundvagnen.",
    "Nu har jag lagt till en knapp på startsidan.",
    "Jag har nu fixat buggen.",
    "Koden har uppdaterats.",
    "Teamet har byggt webbplatsen.",
    "Kundvagnen är nu implementerad.",
    "I've added the login form.",
    "Done. I updated `src/app.ts` so the total is right.",
    "I have now fixed the bug in checkout.",
    "The page has been updated.",
  ])("notices: %s", (text) => expect(claimsChange(text, true)).toBe(true));

  it.each([
    "Jag har inte ändrat index.html.",
    "I haven't changed any files.",
    "Jag kan uppdatera index.html om du vill.",
    "I will update the page next.",
    "När jag har uppdaterat index.html kan du testa.",
    "Once I've updated the page, reload it.",
    "Har jag uppdaterat rätt fil?",
    "Jag har skapat en plan för webbplatsen.",
    "I've added the function to the graph.",
    "Jag har rättat beräkningen av funktionen.",
    "Jag har uppdaterat texten i mejlet.",
    'Skriv "Jag har uppdaterat index.html" i loggen.',
    "Exempel:\n```\nI updated index.html.\n```",
    "Du har ändrat index.html sedan sist.",
  ])("leaves alone: %s", (text) => expect(claimsChange(text, true)).toBe(false));

  it("adds the app's note when nothing has been built", () => {
    expect(withChangeNote("Jag har uppdaterat index.html.", none)).toBe(`Jag har uppdaterat index.html.\n\n${NOTHING_BUILT}`);
    expect(withChangeNote("Vad vill du bygga?", none)).toBe("Vad vill du bygga?");
  });

  it("lets the Manager report what the team really did, and corrects only what it says it did itself", () => {
    for (const text of ["Teamet har uppdaterat index.html.", "Sidan är uppdaterad.", "We've added the cart to the page."]) expect(withChangeNote(text, ran)).toBe(text);
    expect(withChangeNote("Jag har ändrat knappen i index.html.", ran)).toContain(NOT_THIS_REPLY);
    const direct = { ...none, history: [{ role: "assistant", text: "Klart.\n\nChanged in shop by this reply:\n- index.html (changed)" }] };
    expect(withChangeNote("Sidan är uppdaterad.", direct)).toBe("Sidan är uppdaterad.");
    // In a shared project a teammate may have made the change.
    expect(withChangeNote("Sidan är uppdaterad.", { ...none, shared: true })).toBe("Sidan är uppdaterad.");
  });

  it("does not touch a reply that hands the work over, and keeps a question last", () => {
    const plan = 'Jag har uppdaterat sidan i planen.\n<orqestra-plan>{"tasks": []}</orqestra-plan>';
    expect(withChangeNote(plan, none)).toBe(plan);
    const question = '<orqestra-question>{"questions": []}</orqestra-question>';
    expect(withChangeNote(`Jag har uppdaterat index.html.\n${question}`, none)).toBe(`Jag har uppdaterat index.html.\n\n${NOTHING_BUILT}\n\n${question}`);
  });

  // The reply is split and matched by hand-written patterns: a long reply must not make them slow.
  it("reads a very long reply quickly", () => {
    const start = performance.now();
    claimsChange("jag har nu redan också ".repeat(4000) + "har ".repeat(4000), true);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
