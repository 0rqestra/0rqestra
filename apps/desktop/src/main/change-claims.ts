import type { Coordination } from "./manager-context";

// A chat reply that says files were changed when it changed none. The Manager's chat has no tools that write: only a team
// run or Work directly changes files, and both are reported on their own (the run card, work-changes.ts). The prompt
// forbids such claims, but a model can still make one, so the finished text is checked here, in code (no model call),
// and the app adds what it knows. The note becomes part of the reply, so the Manager reads it too on the next turn.
//
// A missed claim is better than a wrong correction: only a finished change to something in a project counts, not a
// promise, a condition, a question, a quote, or work the chat itself does (a plan, an explanation, a chart).

const word = (w: string) => `(?<![\\p{L}\\p{N}_])(?:${w})(?![\\p{L}\\p{N}_])`;
const re = (source: string) => new RegExp(source, "iu");

const SV_DONE = "uppdaterat|ändrat|skapat|lagt (?:till|in)|implementerat|byggt|fixat|rättat|åtgärdat|tagit bort|skrivit(?: om)?|flyttat|bytt|kopplat|installerat|refaktorerat|justerat|infört|raderat|gjort (?:om|klart|ändringar\\p{L}*)";
const EN_DONE = "updated|changed|created|added|implemented|built|fixed|corrected|removed|deleted|rewritten|written|moved|replaced|connected|installed|refactored|adjusted|made (?:the|these|those|all) changes";
const EN_PAST = "updated|changed|created|added|implemented|built|fixed|corrected|removed|deleted|rewrote|wrote|moved|replaced|connected|installed|refactored|adjusted|made (?:the|these|those|all) changes";
const SV_ADV = "(?:(?:nu|redan|också|även|precis|just|därför) )*";
const EN_ADV = "(?:(?:now|already|also|just|successfully|therefore) )*";

const SV_I = word(`(?:jag har|har jag) ${SV_ADV}(?:${SV_DONE})`);
const EN_I = word(`(?:i have|i['’]ve) ${EN_ADV}(?:${EN_DONE})|i ${EN_ADV}(?:${EN_PAST})`);
const BY_ME = re(`${SV_I}|${EN_I}`);

// Said of the team or of the files themselves. These can be true when somebody else has worked in the project.
const SV_WHO = "vi|teamet|agenten|agenterna|utvecklaren|byggaren";
const EN_WHO = "we|the team|the agent|the agents|the developer|the builder";
const BY_ANYONE = re([
  word(`(?:${SV_WHO}) har ${SV_ADV}(?:${SV_DONE})|har vi ${SV_ADV}(?:${SV_DONE})`),
  word(`(?:${EN_WHO}|we['’]ve)(?: have| has)? ${EN_ADV}(?:${EN_DONE})`),
  word(`har ${SV_ADV}(?:uppdaterats|ändrats|skapats|lagts (?:till|in)|implementerats|byggts|fixats|rättats|åtgärdats|tagits bort)`),
  word(`är ${SV_ADV}(?:uppdaterad|uppdaterat|uppdaterade|ändrad|ändrat|ändrade|implementerad|implementerat|fixad|fixat|åtgärdad|åtgärdat)`),
  word(`(?:has|have) ${EN_ADV}been ${EN_ADV}(?:${EN_DONE})`),
].join("|"));

// What the claim is about: a file by name, or a part of a product.
const FILE = /[\w-]+\.(?:html?|css|scss|jsx?|tsx?|mjs|cjs|json|py|sql|md|ya?ml|vue|svelte|go|rs|java|cs|php|rb|swift|kt|sh)(?![\w])/iu;
const PART = re(word([
  "fil(?:en|er|erna)?|kod(?:en|bas(?:en)?)?|(?:webb|hem|start|under|boknings)?sid(?:a|an|or|orna)|webbplats(?:en)?|app(?:en)?|komponent(?:en|er|erna)?|funktion(?:en|er|erna|alitet(?:en)?)?|knapp(?:en|ar|arna)?|meny(?:n|er)?|formulär(?:et)?|inloggning(?:en)?|kundvagn(?:en)?|kassa(?:n)?|databas(?:en)?|server(?:n)?|test(?:et|er|erna)|projektet|layout(?:en)?|bugg(?:en|ar|arna)?",
  "files?|code(?:base)?|(?:web|home)?pages?|(?:web)?site|website|app|components?|functions?|functionality|features?|buttons?|menu|form|login|cart|checkout|database|server|tests?|project|layout|bugs?|api|endpoints?|css|html|stylesheet",
].join("|")));

// Work the chat really does itself: it is in the reply, not in a file.
const IN_CHAT = re(word("plan(?:en|er|erna)?|planering(?:en)?|förslag(?:et|en)?|uppgift(?:en|er|erna)?|fråg(?:a|an|or|orna)|minne(?:t)?|sammanfattning(?:en)?|förklaring(?:en)?|beräkning(?:en|ar|arna)?|uträkning(?:en)?|graf(?:en|er)?|diagram(?:met)?|figur(?:en)?|tabell(?:en)?|lista(?:n)?|svar(?:et)?|plans?|proposals?|tasks?|questions?|memory|summary|explanations?|calculations?|graph|chart|figure|diagram|table|list|answer|reply|example|exempel|exemplet"));
const CONDITION = re(`^\\W*${word("när|om|så fort|efter att|innan|tills|when|once|if|after|before|until|as soon as")}`);

// Only the reply's own words: no code, quotes, or parts the app reads.
const ownWords = (text: string) => text
  .replace(/<orqestra-[a-z-]+>[\s\S]*?(?:<\/orqestra-[a-z-]+>|$)/g, " ")
  .replace(/```[\s\S]*?(?:```|$)/g, " ")
  .replace(/^\s*>.*$/gm, " ")
  .replace(/["“”»«][^"“”»«\n]*["“”»«]/g, " ")
  .replace(/[*_`]/g, "");

// anyone: whether nobody else can have made the change, so that "the page is updated" is a claim about this reply too.
export function claimsChange(text: string, anyone: boolean): boolean {
  return ownWords(text).split(/(?<=[.!?:])\s+|\n+/).some((s) => {
    const sentence = s.trim();
    if (!sentence || sentence.endsWith("?") || CONDITION.test(sentence)) return false;
    if (!BY_ME.test(sentence) && !(anyone && BY_ANYONE.test(sentence))) return false;
    return FILE.test(sentence) || (PART.test(sentence) && !IN_CHAT.test(sentence));
  });
}

export const NOTHING_BUILT = "> **No files were changed.** No agent ran for this reply, so the changes it describes have not been made. Ask for them again to have them made.";
export const NOT_THIS_REPLY = "> **This reply did not change any files.** No agent ran for it. Changes already in the project come from earlier work.";

export interface ChatWork { coordination?: Coordination | undefined; history: { role: string; text: string }[]; shared: boolean }

// Files a team run or an earlier Work directly reply changed in this chat.
function earlierWork(work: ChatWork): boolean {
  return Boolean(work.coordination?.runs.some((r) => r.tasks.some((t) => t.files?.length)))
    || work.history.some((t) => t.role === "assistant" && /^Changed in .+ (?:by this reply|\(not committed\)):$/m.test(t.text));
}

// The finished text of a chat reply, with the app's note when it claims a change. A reply that hands work over (a plan)
// starts that work now, so it is left as it is. A question or a saved fact stays last, where the window reads it.
export function withChangeNote(text: string, work: ChatWork): string {
  if (/<orqestra-plan(?:-request)?>/.test(text)) return text;
  const earlier = earlierWork(work);
  if (!claimsChange(text, !earlier && !work.shared)) return text;
  const note = earlier || work.shared ? NOT_THIS_REPLY : NOTHING_BUILT;
  const at = text.search(/<orqestra-(?:question|remember)>/);
  return at < 0 ? `${text.trimEnd()}\n\n${note}` : `${text.slice(0, at).trimEnd()}\n\n${note}\n\n${text.slice(at)}`;
}
