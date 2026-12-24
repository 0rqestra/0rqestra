import { ROUTES, type Route } from "./route-bench";

// Layer 1, the traffic cop (docs/plan-tre-lager-orkestrering.md): which way a message goes. A direct answer, a quick fix
// by one fast specialist, the orchestrator (planning and several specialists), or one short question back. Clear
// messages are decided here in code, at no cost. An unclear one is put to the cheapest model as strict JSON, with a
// time limit. When the model is unsure, slow or answers anything but that JSON, the message is always orchestrated:
// planning costs more, but never loses work. Measured with benchmarks/routing (route-bench.test.ts).
export interface Triage { route: Route; confidence: number; reason: string; source: "rules" | "model" | "fail-safe" }
export const TRIAGE_THRESHOLD = 0.85;
export const TRIAGE_TIMEOUT_MS = 1500;

// Word edges that know å, ä and ö (JavaScript's \b knows only a-z).
const B = "(?<![\\p{L}\\p{N}_])";
const E = "(?![\\p{L}\\p{N}_])";
const words = (list: string) => new RegExp(`${B}(?:${list})${E}`, "iu");
// Swedish compounds end in the word that counts: "välkomsttexten", "bakgrundsfärgen", "bokningsapp".
const endings = (list: string) => new RegExp(`${B}[\\p{L}-]*(?:${list})${E}`, "iu");

const SMALL_TALK = new RegExp(`^(?:tack|tusen tack|thanks|thank you|hej|hi|hello|ok|okej|okay|bra|great|nice|perfekt|perfect|super|toppen)${E}[^\\n]{0,40}$`, "iu");
const POLITE = /^(?:kan du|skulle du kunna|could you|can you|would you|please)\s+/iu;
const QUESTION = words("vad|hur|varför|vilken|vilket|vilka|när|vem|what|what's|how|why|which|when|who|is|are|does|do|förklara|explain|berätta|tell me");
const WORK = words("bygg|bygga|skapa|gör|göra|lägg till|lägg in|ändra|byt|byt ut|ta bort|fixa|rätta|uppdatera|översätt|implementera|centrera|öka|minska|sätt|flytta|byta|make|build|create|add|change|fix|update|remove|delete|rename|implement|translate|increase|decrease|center|centre|set|replace|move|swap|correct|refactor|refaktorera|write|skriv|develop|utveckla");
const BUILD = words("bygg|bygga|skapa|gör|utveckla|programmera|koda|build|create|make|develop|code");
const PRODUCT = endings("app|appen|spel|spelet|game|sida|sidan|hemsida|webbsida|site|website|page|shop|butik|system|systemet|plattform|platform|portal|tjänst|service|board|dashboard|quiz|bot");
const SMALL = endings("färg|färgen|color|colour|bakgrund|bakgrunden|background|text|texten|rubrik|rubriken|rubrikerna|title|titel|titeln|heading|label|etikett|tecken|copyright|year|år|årtal|stavfel|stavfelet|typo|typsnitt|typsnittet|font|padding|marginal|marginalen|margin|storlek|storleken|size|större|mindre|bigger|larger|smaller|rounded|rundad|rundade|understrukna|understruken|underline|underlined|fetstil|bold|kursiv|italic|centrerad|centered|skugga|shadow|border|kant|kanten|ikon|ikonen|icon|logga|loggan|logo|port|porten|variabel|variabeln|variable|loggen|console\\.log|kommentar|kommentaren|comment|knapp|knappen|button|länk|länken|länkarna|link|links|sidfot|sidfoten|footer|header|sidhuvud|placeholder");
// Work that needs more than one place changed or more than one specialist.
const HEAVY = words("api|endpoint|endpoints|backend|databas|databasen|database|db|sqlite|websocket|websockets|localstorage|inloggning|logga in|login|sign in|konto|konton|accounts|lösenord|password|betalning|payment|kassa|checkout|test|tester|tests|enhetstester|unit tests|varje|alla|hela|every|all|whole|entire|client and|klient och");
const DEBUG = words("kraschar|krasch|crash|crashes|crashing|funkar inte|fungerar inte|doesn't work|does not work|isn't working|broken|trasig|trasigt|hitta felet|find the bug|fix the bug|felsök|debug");
const REVIEW = words("granska|granskning|review|analysera|analyze|analyse|audit|kodgranskning");
const VAGUE = words("det|den|detta|denna|det där|allt|något|nåt|it|it's|this|that|everything|something|stuff|things|help me|hjälp mig");

const rule = (route: Route, confidence: number, reason: string): Triage => ({ route, confidence, reason, source: "rules" });

// The rules alone. Below TRIAGE_THRESHOLD a route is only a guess, for the model or the fail-safe to settle.
export function triageRules(message: string): Triage {
  const text = message.trim();
  // Quoted text and file names are content, not instructions ("byt 'Logga in' mot 'Sign in'", "server.js").
  const plain = text.replace(/(["'`´‘’“”])[^"'`´‘’“”\n]{1,80}\1/gu, " QUOTE ").replace(/[\w./-]+\.(?:m?[jt]sx?|cjs|py|html?|css|json|md|vue|svelte)\b/giu, " FILE ");
  const request = plain.replace(POLITE, "");
  const count = text.split(/\s+/).filter(Boolean).length;
  const files = (text.match(/[\w./-]+\.(?:m?[jt]sx?|cjs|py|html?|css|json|md|vue|svelte)\b/giu) ?? []).length;
  const concrete = SMALL.test(plain) || PRODUCT.test(plain) || files > 0 || /QUOTE|\d/.test(plain);
  const work = WORK.test(request) && !(QUESTION.test(request.split(/\s+/)[0] ?? "") && !POLITE.test(plain));
  const list = (plain.match(/,/g) ?? []).length + (/,[^,]+\b(?:och|and)\b/iu.test(plain) ? 1 : 0);

  if (!text) return rule("clarify", 0.95, "empty message");
  if (SMALL_TALK.test(text) && !WORK.test(text)) return rule("answer", 0.95, "small talk");
  if ((count <= 6 && VAGUE.test(plain) && !concrete) || (count <= 2 && !concrete)) return rule("clarify", 0.9, "too vague to act on");
  if (DEBUG.test(plain)) return rule("orchestrate", 0.9, "debugging needs a specialist and the code");
  if (REVIEW.test(plain)) return rule("orchestrate", 0.9, "a review or analysis of the code");
  if (!work && (QUESTION.test(request.split(/\s+/)[0] ?? "") || /\?\s*$/.test(text))) return rule("answer", 0.9, "a question, no work asked for");
  if (work && BUILD.test(request) && PRODUCT.test(plain)) return rule("orchestrate", list >= 2 ? 0.95 : 0.9, "a product to build");
  if (work && (HEAVY.test(plain) || list >= 2 || files > 1)) return rule("orchestrate", 0.88, "several parts or files");
  if (work && SMALL.test(plain) && count <= 14) return rule("quick_fix", 0.9, "one small change");
  if (work) return rule("orchestrate", 0.7, "work, size unclear");
  return rule("answer", 0.6, "no work asked for");
}

// What the cheapest model is asked when the rules are unsure: only the JSON, no reasoning.
export function triagePrompt(message: string): string {
  return [
    "Route the user's message for an AI coding team. Reply with only this JSON and nothing else:",
    '{"route":"answer"|"quick_fix"|"orchestrate"|"clarify","confidence":0.0-1.0,"reason":"at most 12 words"}',
    "answer: a reply in text, no files changed. quick_fix: one small change in one file. orchestrate: a feature, several",
    "files, a whole app or game, debugging, a review or tests. clarify: too vague to act on without one short question.",
    "Message:",
    message.slice(0, 2000),
  ].join("\n");
}

// The model's answer, if it is exactly the JSON asked for.
export function parseTriage(raw: string): Omit<Triage, "source"> | null {
  let value: unknown;
  try { value = JSON.parse(raw.trim()); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => !["route", "confidence", "reason"].includes(k))) return null;
  if (!ROUTES.includes(v.route as Route)) return null;
  if (typeof v.confidence !== "number" || !Number.isFinite(v.confidence) || v.confidence < 0 || v.confidence > 1) return null;
  if (typeof v.reason !== "string" || v.reason.length > 200) return null;
  return { route: v.route as Route, confidence: v.confidence, reason: v.reason };
}

export interface TriageDeps {
  // Asks the cheapest model (reasoning off) and resolves with its text; aborted when the time is up.
  ask?: (prompt: string, signal: AbortSignal) => Promise<string>;
  timeoutMs?: number;
}

const failSafe = (reason: string): Triage => ({ route: "orchestrate", confidence: 0, reason, source: "fail-safe" });

export async function triage(message: string, deps: TriageDeps = {}): Promise<Triage> {
  const rules = triageRules(message);
  if (rules.confidence >= TRIAGE_THRESHOLD) return rules;
  if (!deps.ask) return failSafe(`rules unsure (${rules.reason}), no quick check`);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), deps.timeoutMs ?? TRIAGE_TIMEOUT_MS); });
  try {
    const raw = await Promise.race([deps.ask(triagePrompt(message), controller.signal), late]);
    if (raw === "late") { controller.abort(); return failSafe("quick check too slow"); }
    const parsed = parseTriage(raw);
    if (!parsed) return failSafe("quick check gave no usable JSON");
    if (parsed.confidence < TRIAGE_THRESHOLD) return failSafe(`quick check unsure (${parsed.confidence})`);
    return { ...parsed, source: "model" };
  } catch {
    return failSafe("quick check failed");
  } finally {
    clearTimeout(timer);
  }
}
