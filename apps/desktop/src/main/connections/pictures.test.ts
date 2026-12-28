import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OpenAICompatibleAdapter, requestBody, type FetchLike } from "./openai-compatible.js";
import type { Attachment } from "../attachments.js";
import type { ChatEvent, ChatRequest, ProviderStatus } from "../providers/types.js";
import type { Wire } from "./catalog.js";

// Pictures and PDFs sent to your own server or an API key (an OpenAI-compatible connection), with a fake server.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-pictures-"));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const file = (name: string, kind: Attachment["kind"], mediaType: string, bytes: Buffer): Attachment => {
  const at = path.join(dir, name);
  fs.writeFileSync(at, bytes);
  return { id: "0".repeat(24), name, kind, mediaType, size: bytes.length, path: at };
};
const picture = file("screen.png", "image", "image/png", PNG);
const pdf = file("report.pdf", "pdf", "application/pdf", Buffer.from("%PDF-1.4 not a real PDF"));

const status = (): ProviderStatus => ({
  provider: "conn_0123456789abcdef", name: "My server", installed: true, version: null, signedIn: true, plan: null, subscription: true,
  models: [{ id: "llava:7b", label: "llava:7b", efforts: [], isDefault: true }], limits: [], problem: null,
});

function server(wire: Wire, answer: (body: Record<string, unknown>) => { status: number; json: unknown }) {
  const bodies: Record<string, unknown>[] = [];
  const fetch: FetchLike = async (_url, init) => {
    const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
    bodies.push(body);
    const a = answer(body);
    return { ok: a.status < 300, status: a.status, headers: { get: () => "application/json" }, text: async () => JSON.stringify(a.json) };
  };
  const adapter = new OpenAICompatibleAdapter({ id: "conn_0123456789abcdef", endpoint: () => ({ baseUrl: "http://127.0.0.1:9/v1", wire, key: null }), status, fetch });
  return { bodies, adapter };
}
const ask = (attachments: Attachment[]): ChatRequest => ({ provider: "conn_0123456789abcdef", model: null, effort: null, history: [], text: "What is in this picture?", cwd: dir, attachments });
const answered = { status: 200, json: { choices: [{ message: { role: "assistant", content: "A chat window." }, finish_reason: "stop" }] } };
async function events(adapter: OpenAICompatibleAdapter, request: ChatRequest): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of adapter.chat(request).events) out.push(e);
  return out;
}

describe("pictures and PDFs to an OpenAI-compatible connection", () => {
  it("sends a picture after the text, inline in the OpenAI format, and the answer comes back", async () => {
    const { bodies, adapter } = server("chat", () => answered);
    const out = await events(adapter, ask([picture]));
    expect(out.at(-1)).toMatchObject({ type: "completed", text: "A chat window." });
    const content = (bodies[0]!.messages as { content: unknown }[])[0]!.content as { type: string; text?: string; image_url?: { url: string } }[];
    expect(content[0]).toMatchObject({ type: "text" });
    expect(content[0]!.text).toContain("What is in this picture?");
    expect(content[1]).toEqual({ type: "image_url", image_url: { url: `data:image/png;base64,${PNG.toString("base64")}` } });
  });

  it("sends a PDF as its text, and a message without pictures as plain text", async () => {
    const { bodies, adapter } = server("chat", () => answered);
    const out = await events(adapter, ask([pdf]));
    expect(out.at(-1)).toMatchObject({ type: "completed" });
    const content = (bodies[0]!.messages as { content: unknown }[])[0]!.content;
    expect(typeof content).toBe("string");
    expect(content).toContain('Attached file "report.pdf"');
    expect(requestBody("chat", "m", "Hello")).toEqual({ model: "m", messages: [{ role: "user", content: "Hello" }], stream: true });
  });

  it("says the model may not read pictures when the server refuses the picture", async () => {
    const { adapter } = server("chat", () => ({ status: 400, json: { error: { message: "Invalid content type. image_url is only supported by certain models." } } }));
    const out = await events(adapter, ask([picture]));
    expect(out.at(-1)).toMatchObject({ type: "failed", reason: "provider_error" });
    const message = (out.at(-1) as { message: string }).message;
    expect(message).toMatch(/^My server could not take the picture\. Its model may not read pictures: choose one that does, or send the message without it\. \(400: Invalid content type/);
  });

  it("a server that only takes text (Responses) says so before sending", async () => {
    const { bodies, adapter } = server("responses", () => answered);
    const out = await events(adapter, ask([picture]));
    expect(out.at(-1)).toMatchObject({ type: "failed", message: "My server cannot take pictures. Send the message without them, or choose another AI." });
    expect(bodies).toHaveLength(0);
  });
});
