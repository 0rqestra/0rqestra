import { describe, expect, it } from "vitest";
import { inlineVisualRequest, presentationNeed } from "./visual-format.js";
import { IntelligentRouter } from "./intelligent-routing.js";

// A question about a picture is not a request for a drawing. "What is in this picture?" with a screenshot made the app
// ask the AI a second time for a visual block and then add "The requested visualization could not be completed."
describe("a picture the person points at is not a request for a drawing", () => {
  it("leaves questions about an existing picture alone", () => {
    for (const text of [
      "What is in this picture?",
      "Describe the image",
      "Can you read the text in the attached image?",
      "Vad är det på bilden?",
      "Beskriv bilden",
      "Vad står det i den här bilden?",
      "How do I change my profile picture?",
      "How do I make a Docker image smaller?",
    ]) {
      expect(presentationNeed(text), text).toEqual([]);
      expect(inlineVisualRequest(text), text).toBe(false);
    }
  });

  it("a message that comes with a picture is about that picture", () => {
    expect(presentationNeed("Vad är det här för bild?")).toContain("figure");
    expect(presentationNeed("Vad är det här för bild?", true)).toEqual([]);
    expect(inlineVisualRequest("What do you see in these images?", true)).toBe(false);
    // Asking for a drawing still asks for one, picture or not.
    expect(presentationNeed("Rita om bilden som ett flödesschema", true)).toContain("diagram");
    expect(inlineVisualRequest("Draw a diagram of what the screenshot shows", true)).toBe(true);
  });

  it("still draws when a picture is asked for", () => {
    for (const text of ["Förklara fotosyntesen med en bild", "Can you show me a picture of a plant cell?", "generate images of the proof", "Gör bilder som visar månens faser"]) {
      expect(presentationNeed(text), text).toContain("figure");
      expect(inlineVisualRequest(text), text).toBe(true);
    }
  });

  it("the router does not raise the bar for a visual when the picture is the person's own", () => {
    const router = new IntelligentRouter();
    const ask = (attachments: string[]) => router.assess({ surface: "chat", text: "Vad är det här för bild?", message: "Vad är det här för bild?", attachments });
    expect(ask([]).reasons).toContain("a visual explanation helps");
    expect(ask(["image"]).reasons).not.toContain("a visual explanation helps");
  });
});
