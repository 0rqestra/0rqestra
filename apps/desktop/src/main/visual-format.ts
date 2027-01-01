// Visual answers (docs/orchestra-plan.md, "The right way to explain"): the router reads what the person wants to see,
// and only then does a model get the instruction for the fitting block types. Orqestra draws every block with
// established libraries in the window (ui/visuals.mjs), the same whichever model wrote it. Nothing a model writes is
// run as code: each block is data, checked before it is drawn.

export type VisualKind = "plot" | "plot3d" | "chart" | "figure" | "diagram";

// What the person asks to see, read from the message itself (not the subject): a function or curve, a surface or 3D
// shape, data to compare, a process with steps, or a figure of a situation. Swedish and English.
const ASK_TO_SEE = /(?<![\p{L}\p{N}_])(visualisera\w*|visualisering\w*|visualiser\w*|visualiz\w*|visualis\w*|illustrera\w*|illustrate|åskådliggör\w*|visa (det |detta |hur )?(grafiskt|visuellt|med en bild)|rita\w*|skissa\w*|sketch|draw|plotta\w*|plot|graf\w*|graph\w*|diagram\w*|chart|figur\w*|figure)\b/iu;
// "bild", "picture" or "image" on its own asks for a picture to be drawn ("förklara med en bild", "generate images of
// the proof"), but not when it points at one that exists: "this picture", "the image", "my profile picture", a Docker
// image, or the Swedish definite form ("bilden", "på bilden"). A message that comes with a picture is about that
// picture (withPicture): "What is in this picture?" made the app ask the AI a second time for a drawing and then add
// "The requested visualization could not be completed." under the answer.
const PICTURE_ASKED = /(?<![\p{L}\p{N}_])(?<!(?<![\p{L}\p{N}_])(?:this|that|the|these|those|my|your|our|his|her|their|its|attached|uploaded|above|previous|same|docker|container|base|disk|profile|denna|detta|dessa|min|mina|din|dina|vår|våra|bifogad|bifogade|uppladdad|uppladdade)\s+(?:[\p{L}-]+\s+)?)(?:bild|bilder|bidler|pictures?|images?)(?![\p{L}\p{N}_])/iu;
const SURFACE = /\b(3d|3-d|tredimensionell\w*|three-dimensional|yta|ytan|ytor|surface|f\s*\(\s*x\s*,\s*y\s*\)|z\s*=)/i;
const FUNCTION = /\b(funktion\w*|function|kurva\w*|curve|y\s*=|f\s*\(\s*x\s*\)|sinus\w*|cosinus\w*|sin\s*\(|cos\s*\(|exponential\w*|exponentiell\w*|parabel\w*|parabola|derivata\w*|derivative|lutning|slope|asymptot\w*|nollställe\w*|ekvation\w*|equation)\b/i;
const PARAMETER = /\b(parameter\w*|reglage|slider|hur (ändras|påverkar|förändras)|how does .{1,40} (change|affect)|när .{1,30} (ökar|minskar|ändras))\b/i;
const DATA = /\b(stapeldiagram|cirkeldiagram|linjediagram|bar chart|pie chart|line chart|histogram|statistik\w*|statistics|jämför\w* (siffror|data|värden|priser|resultat)|compare (the )?(numbers|data|values|prices|results)|över tid|over time|trend\w*|andel\w*|procent per|per år|per month|per månad)\b/i;
const NUMBERS = /(\d[\d\s.,]*\s*(%|kr|sek|usd|st|år|kg|m|°)?[,;\s]+){4,}/i;
const PROCESS = /\b(flödesschema\w*|flowchart|flow chart|processen?|process|arbetsflöde\w*|workflow|tidslinje\w*|timeline|beslutsträd\w*|decision tree|sekvensdiagram\w*|sequence diagram|livscykel\w*|lifecycle|steg för steg hur|the steps of)\b/i;
const SITUATION = /\b(frikroppsdiagram\w*|free[- ]body|kraftdiagram\w*|krafter\w* på|forces on|balk\w*|beam|fackverk\w*|truss|triangel\w*|triangle|vektor\w*|vector|vinkel\w*|angle|geometri\w*|geometry|krets\w*|circuit|lutande plan\w*|inclined plane|pendel\w*|pendulum|utbud och efterfrågan|supply and demand)\b/i;

// An explicit visual explanation is an inline answer, not a request for a separate app or files.
// "Skapa en roterbar 3D-yta för z = …" asks to see a surface without a word like "visualisera".
const MAKE = /\b(skapa|gör|bygg|rita|visa|create|make|build|draw|show|generate|generera)\b/i;
// Something to drag or turn: sliders, controls, "interactive". Asked for in a reply, it is always something to see.
const INTERACTIVE = /\b(interaktiv\w*|interactive|reglage|slider\w*|skjutreglage|kontroller för|controls? for|dra i|drag the)\b/i;
// "Visa hur 100 000 kr växer", "show how the price changes over time": how a quantity behaves, asked to be shown.
const SHOW_HOW = /\b(visa|show|illustrera|illustrate|demonstrera|demonstrate)\b[^.?!\n]{0,80}\b(hur|how)\b[^.?!\n]{0,80}(?<![\p{L}\p{N}_])(växer|ökar|minskar|sjunker|stiger|ändras|förändras|utvecklas|påverkas|påverkar|beror|fördelas|rör sig|grows|increases|decreases|falls|rises|changes|evolves|develops|depends|affects|moves|behaves)\b/iu;
const asksToSee = (text: string, withPicture = false) => ASK_TO_SEE.test(text) || (!withPicture && PICTURE_ASKED.test(text)) || (MAKE.test(text) && INTERACTIVE.test(text)) || SHOW_HOW.test(text) ||
  (MAKE.test(text) && SURFACE.test(text) && /\b(3d|3-d|yta|ytan|surface|z\s*=)/i.test(text));
// A quantity over a span of time or another variable: a curve, not bars of made-up data.
const GROWTH = /\b(ränta på ränta|compound\w*|tillväxt\w*|growth|växer|grows?|avkastning|return|ränta|interest|sparande|saving\w*|inflation|avskrivning\w*|depreciation|halveringstid|half-life|förfall\w*|decay|befolkning\w*|population|under \d+ (år|månader|dagar)|over \d+ (years|months|days)|över tid|over time)\b/i;
// Something that moves or changes in time (a damped pendulum, an oscillation, a differential equation's solution):
// its cases are curves over time, so a plot, besides any figure of the situation.
const DYNAMICS = /\b(differentialekvation\w*|differential equations?|svängning\w*|oscillat\w*|dämpad\w*|dämpning\w*|damped|damping|harmonisk\w*|harmonic|rörelseekvation\w*|equations? of motion|tidsförlopp\w*|som funktion av tiden|as a function of time)\b/i;
// Work on the project or by the team is never an inline answer, whatever it also asks to see.
const PROJECT_WORK = /(?<![\p{L}\p{N}_])(med teamet|with the team|teamet ska|agenterna|the agents|(?:uppdatera|ändra|update|change|edit|bygg|build) .{0,30}(?:projekt|project)\w*)\b/iu;
// A product the team builds or changes: a game, an app or a site, in its Swedish forms too ("3D-spelet", "appen").
// "Bygg ett 3D-spel där två spelare skjuter" asks for a game, not for a rotatable surface: "3d" and "interaktiv" alone
// made it a plot3d answer, and the correction attempt then forbade a plan (deep audit, 27 December 2026, the 3D duel).
const PRODUCT = /(?<![\p{L}\p{N}_])(?:[\p{L}-]*(?:spel|spelet|spelen|spelets)|games?(?![\s-]+theor)|gamet|shooter\w*|multiplayer|flerspelar\w*|apps?|appen|apparna|appens|application\w*|applikation\w*|webbapp\w*|web app|websites?|web pages?|webpages?|webbsid\w*|hemsid\w*)(?![\p{L}\p{N}_])/iu;
const PRODUCT_VERB = /(?<![\p{L}\p{N}_])(?:bygg|bygga|skapa|gör|göra|utveckla|programmera|koda|ändra|uppdatera|fixa|lägg till|förvandla|build|create|make|develop|program|code|change|update|fix|add|turn|convert)(?![\p{L}\p{N}_])/iu;
// "Gör en graf av spelets poäng" asks for a graph about a game: the thing to make is the visual, not the game.
const VISUAL_OBJECT = /(?<![\p{L}\p{N}_])(?:gör|skapa|rita|bygg|visa|generera|make|create|draw|build|show|generate)\s+(?:(?:en|ett|a|an|the|ny|nytt|new|enkel|enkelt|simple|interaktiv\w*|interactive|roterbar\w*|rotatable|3d)\s+){0,3}(?:graf\w*|diagram\w*|charts?|graphs?|plots?|figur\w*|figures?|yt(?:a|an|or)|surfaces?|kurv\w*|curves?|flödesschem\w*|flowcharts?|visualisering\w*|visuali[sz]ations?|illustration\w*)(?![\p{L}\p{N}_])/iu;
// Work on a product: the team builds it, and no visual block stands in for it.
export function productWork(message: string): boolean {
  return buildIntent(message).build;
}

// ---- What the person wants made: a product built by the team, or an answer --------------------------------------------
// One decision for the whole app: the window (ui/chats.mjs needsProject: does a chat become a project?) and the main
// process (the visual blocks, the Manager's prompt) both read it, so they can no longer disagree. They did: the window
// had its own word list that knew "spel" but not "racingspel", so "Bygg ett … 3D-racingspel …" stayed an answer in Chats
// and was drawn as a 3D graph (1 January 2027), while this file already called it a game.
// It reads the request's shape, not a list of sentences: a request to make something, whose thing is a product. Swedish
// joins words, so a word counts by its head (the last part: racing|spel, boknings|sida, flyg|simulator, webb|shop). A
// list of what software has (a main menu, levels, opponents, a login) makes it a product too, and so does a follow-up
// that changes what the conversation is already building. Rules that cannot tell leave it to the Manager
// (PROJECT_NEEDED below), which reads the whole message.
export interface IntentTurn { role?: string; kind?: string; text?: string }
export interface IntentContext { history?: IntentTurn[]; inProject?: boolean }
export interface BuildIntent { build: boolean; reason: string }

// The Manager's answer in Chats when the person wants a product built: the window then makes the chat a project and
// sends the message again there, where the team plans and builds it.
export const PROJECT_NEEDED = "<orqestra-project-needed/>";

const MAKE_VERB = /(?<![\p{L}\p{N}_])(?:bygg|bygga|bygger|skapa|skapar|gör|göra|utveckla|programmera|koda|implementera|designa|sätt upp|ta fram|skriv|skriva|build|create|make|develop|program|code|implement|design|set up|write|put together|jag vill ha|jag behöver|i want|i need|i'd like)(?![\p{L}\p{N}_])/iu;
const CHANGE_VERB = /(?<![\p{L}\p{N}_])(?:ändra|uppdatera|fixa|rätta|lägg till|lägga till|ta bort|byt|byta|förbättra|gör (?:den|det|dem|spelet|appen|sidan)|förvandla|add|change|update|fix|remove|replace|improve|turn|convert|make (?:it|the))(?![\p{L}\p{N}_])/iu;
// Heads of a product word. A compound ends with one of them: "racingspel", "bokningssidan", "todo-app".
const HEADS = "spel|game|app|applikation|application|program|mjukvara|software|sida|site|sajt|webbplats|website|webpage|hemsida|shop|butik|store|simulator|system|verktyg|tool|plattform|platform|portal|tjänst|service|dashboard|bot|plugin|tillägg|extension|api|backend|frontend|server|spelmotor|engine|crm|cms|erp|saas|prototyp|prototype|mvp|shooter|multiplayer";
const INFLECTION = "(?:en|et|er|erna|ar|arna|or|orna|n|s|ets|ens|ns|es)?";
const PRODUCT_WORD = new RegExp(`(?<![\\p{L}\\p{N}_])[\\p{L}\\p{N}]*(?:${HEADS})${INFLECTION}(?![\\p{L}\\p{N}_])`, "iu");
// Words ending like a head that are not products: a button ("knapp"), a surface side ("framsida"), a solar system.
const NOT_PRODUCT = /(?<![\p{L}\p{N}_])(?:knapp\w*|happ\w*|framsid\w*|baksid\w*|insid\w*|utsid\w*|solsystem\w*|nervsystem\w*|ekosystem\w*|koordinatsystem\w*|ekvationssystem\w*|system of equations|program(?:met)? (?:på tv|i tv)|tv-program\w*|instagram\w*|diagram\w*|histogram\w*|flödesschema)(?![\p{L}\p{N}_])/iu;
// What software has: naming two of these is describing a product, whatever it is called.
const FEATURE = /(?<![\p{L}\p{N}_])(?:huvudmeny\w*|meny\w*|main menu|menu|nivå\w*|levels?|banor|banorna|bana|tracks?|motståndare|opponents?|fiender|enemies|spelare|players?|bilfysik|fysik\w*|physics|highscore\w*|poäng\w*|scores?|ljud\w*|sound|musik|music|kontroller|controls|inloggning\w*|login|log in|sign in|konto\w*|accounts?|användare|users?|databas\w*|database|betalning\w*|payments?|kundvagn\w*|cart|checkout|bokning\w*|bookings?|adminpanel\w*|admin|notiser|notifications|sökfunktion\w*|search|filter\w*|responsiv\w*|responsive|mörkt läge|dark mode|animation\w*|grafik|graphics|sparfunktion\w*|save games?|multiplayer|flerspelar\w*)(?![\p{L}\p{N}_])/giu;
// A question about something, not a request to make it: "Hur bygger man ett spel?", "What is a CRM?".
const QUESTION = /^\s*(?:hur|vad|varför|vilken|vilket|vilka|när|är det|kan man|ska man|bör man|how|what|why|which|when|is it|is there|should|does|do you know)\b/i;
const POLITE_ASK = /(?<![\p{L}\p{N}_])(?:kan du|skulle du kunna|vill du|could you|can you|would you|please|snälla)(?![\p{L}\p{N}_])/iu;
// Pointing at what the conversation is about: "bygg det", "gör om den", "build it".
const POINTER = /(?<![\p{L}\p{N}_])(?:den|det|dem|denna|detta|dessa|spelet|appen|sidan|it|this|that|them|one)(?![\p{L}\p{N}_])/iu;

const productNamed = (text: string) => PRODUCT_WORD.test(text.replace(new RegExp(NOT_PRODUCT.source, "giu"), " "));
const features = (text: string) => new Set((text.match(FEATURE) ?? []).map((w) => w.toLowerCase().slice(0, 5))).size;

export function buildIntent(message: string, context: IntentContext = {}): BuildIntent {
  const text = String(message ?? "").slice(0, 4000);
  if (!text.trim()) return { build: false, reason: "empty" };
  // "Gör en graf av spelets poäng": the thing to make is the visual.
  if (VISUAL_OBJECT.test(text) && !/(?<![\p{L}\p{N}_])(?:bygg|build|skapa|create|make|gör)\s+(?:(?:en|ett|a|an|the|ny|nytt|new)\s+)?[\p{L}\p{N}-]*(?:spel|game|app|sida|site)/iu.test(text)) return { build: false, reason: "a visual to draw" };
  const asks = !QUESTION.test(text) || POLITE_ASK.test(text);
  const make = MAKE_VERB.test(text) || CHANGE_VERB.test(text);
  if (asks && make && (productNamed(text) || (PRODUCT_VERB.test(text) && PRODUCT.test(text)))) return { build: true, reason: "a product to make" };
  if (asks && MAKE_VERB.test(text) && features(text) >= 2) return { build: true, reason: "a product described by its features" };
  // A follow-up: a change to what is being built, or "bygg det" after a product was talked about.
  const earlier = (context.history ?? []).slice(-6).filter((t) => (t.role ?? t.kind) === "user" || (t.role ?? t.kind) === "assistant").map((t) => String(t.text ?? ""));
  const building = context.inProject || earlier.some((t) => productNamed(t) && (MAKE_VERB.test(t) || /<orqestra-plan\b/i.test(t)));
  if (asks && building && (CHANGE_VERB.test(text) || (MAKE_VERB.test(text) && POINTER.test(text)))) return { build: true, reason: "a change to what is being built" };
  return { build: false, reason: "an answer" };
}
// withPicture: the message comes with a picture, so "bild", "picture" or "image" alone is about that one.
export function inlineVisualRequest(message: string, withPicture = false): boolean {
  return asksToSee(message, withPicture) && !PROJECT_WORK.test(message) && !productWork(message) && !/\b(website|web page|webpage|web app|application|app|webbsida|hemsida|webbapp|applikation|(?:save|export|download|spara|exportera|ladda ner) .{0,30}(?:file|fil|png|pdf|svg)|(?:write|create|build|edit|update|add|skriv|skapa|bygg|ändra|uppdatera|lägg till) .{0,45}(?:report|document|rapport|dokument|presentation|repo|repository|codebase|kodbas|file|fil)(?:s|en|et|er|erna)?)\b/i.test(message);
}

export function presentationNeed(message: string, withPicture = false): VisualKind[] {
  const text = message.slice(0, 4000);
  if (productWork(text)) return [];
  const asks = asksToSee(text, withPicture);
  const kinds = new Set<VisualKind>();
  if (SURFACE.test(text) && (asks || FUNCTION.test(text))) kinds.add("plot3d");
  // A surface's own formula (z = sin(x)·cos(y)) is not also a 2D graph.
  if (!kinds.has("plot3d") && FUNCTION.test(text) && (asks || PARAMETER.test(text))) kinds.add("plot");
  // Sliders or "interactive" make it a plot of x with parameters (only plot and plot3d have sliders), with or without
  // a named graph or formula; so does a quantity that grows or changes over time (x is then the time).
  if (!kinds.has("plot3d") && asks && (PARAMETER.test(text) || INTERACTIVE.test(text) || GROWTH.test(text) || SHOW_HOW.test(text))) kinds.add("plot");
  if (!kinds.has("plot3d") && asks && DYNAMICS.test(text)) kinds.add("plot");
  if ((DATA.test(text) || (asks && NUMBERS.test(text))) && !(kinds.has("plot") && INTERACTIVE.test(text))) kinds.add("chart");
  if (PROCESS.test(text) && (asks || /\b(förklara|explain|beskriv|describe|hur går|how does)\b/i.test(text))) kinds.add("diagram");
  if (SITUATION.test(text) && (asks || /\b(förklara|explain|beräkna|calculate|bestäm|determine)\b/i.test(text))) kinds.add("figure");
  // Asked to see something, with nothing more specific: the model picks between a figure and a chart.
  if (asks && !kinds.size) { kinds.add("figure"); if (NUMBERS.test(text)) kinds.add("chart"); }
  return [...kinds];
}

const INTRO = [
  "Visuals: the app can draw a few kinds of fenced blocks in your reply. Add one only when it makes the answer clearly",
  "easier to understand, never as decoration, and at most two per reply. Write the explanation as usual around it; the",
  "block does not replace the text. If the user asks for an image, diagram or visualization of an explanation, actually",
  "emit at least one matching block in this reply. Do not merely describe how to draw it, claim you cannot draw it, ask",
  "whether they want one, or delegate to a website. These blocks render directly in chat. For a proof, draw the geometry",
  "and explain how each visual element corresponds to the equations. Only plan a separate product when explicitly requested.",
  "Sliders and interactive graphs ARE supported: when the person asks for controls, sliders or something interactive,",
  "write a plot (or plot3d) block with one param per quantity they want to vary. Never say interactivity is unsupported.",
  "Each block holds data only in the exact form below (JSON with double quotes, no",
  "comments). Math inside a block is plain formula text, not LaTeX. Never write plan tags or other markup around it.",
  "Label every slider and axis so a reader understands it: the quantity in words or its usual symbol with units",
  "(\"σx\", \"ρ\", \"Damping γ (1/s)\"), never a bare code name such as \"sx\" or \"rho\".",
].join("\n");

const FORMS: Record<VisualKind, string> = {
  plot: [
    "A graph of functions of x, with optional sliders for parameters:",
    "```plot",
    '{"title": "y = a·sin(b·x)", "x": [-6.28, 6.28], "y": [-3, 3], "functions": [{"expr": "a*sin(b*x)", "label": "a·sin(bx)"}], "params": [{"name": "a", "min": 0, "max": 3, "value": 1, "step": 0.1, "label": "amplitude"}, {"name": "b", "min": 0.5, "max": 4, "value": 1, "step": 0.5}]}',
    "```",
    "expr uses x, the params' names, numbers, + - * / ^, parentheses and sin cos tan asin acos atan sinh cosh tanh exp log",
    "log10 sqrt abs floor ceil round min max sign, with the constants pi and e. \"y\" (the visible range) and \"params\" are",
    "optional; at most 4 functions and 4 params. x need not be an angle: for something over time, x is the time and",
    "xLabel/yLabel name the axes, for example savings with a monthly deposit m and a yearly return r percent:",
    '{"title": "Savings over 30 years", "x": [0, 30], "xLabel": "Years", "yLabel": "kr", "functions": [{"expr": "100000*(1+r/100)^x + m*12*((1+r/100)^x-1)/(r/100)", "label": "Total"}, {"expr": "100000 + m*12*x", "label": "Paid in"}], "params": [{"name": "r", "min": 1, "max": 15, "value": 7, "step": 0.5, "label": "Yearly return (%)"}, {"name": "m", "min": 0, "max": 10000, "value": 2000, "step": 500, "label": "Monthly saving (kr)"}]}',
    "Check that every name in an expr is x or one of the params, and that the formula is right for the question.",
  ].join("\n"),
  plot3d: [
    "A rotatable surface z = f(x, y), with optional sliders:",
    "```plot3d",
    '{"title": "z = sin(x)·cos(y)", "x": [-3.14, 3.14], "y": [-3.14, 3.14], "z": "a*sin(x)*cos(y)", "params": [{"name": "a", "min": 0.5, "max": 2, "value": 1, "step": 0.1}]}',
    "```",
    "z uses x, y, the params' names and the same functions as a graph.",
  ].join("\n"),
  chart: [
    "A chart of data (kind: bar, line, scatter or pie):",
    "```chart",
    '{"title": "Sales per year", "kind": "bar", "x": ["2023", "2024", "2025"], "series": [{"name": "Sweden", "y": [12, 15, 19]}, {"name": "Norway", "y": [8, 9, 13]}], "xLabel": "Year", "yLabel": "MSEK"}',
    "```",
    "Use only numbers the person gave or that are well established; never invent data. A pie has one series.",
  ].join("\n"),
  figure: [
    "A teaching figure in SVG (forces, a beam, a triangle with angles, a circuit, a labelled sketch):",
    "```figure",
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160"><line x1="20" y1="120" x2="300" y2="120" stroke="black" stroke-width="3"/><text x="160" y="145" text-anchor="middle" font-size="14">L = 4 m</text></svg>',
    "```",
    "Only plain shapes (line, rect, circle, ellipse, polygon, polyline, path, text, g, marker and defs for arrowheads) with",
    "presentation attributes. No style, script, links, images, foreignObject or animation. Dark strokes on a light",
    "background, readable labels, a viewBox and no fixed width or height.",
  ].join("\n"),
  diagram: [
    "A flowchart or process as a Mermaid diagram (flowchart, sequenceDiagram, stateDiagram-v2, timeline or pie):",
    "```mermaid",
    "flowchart LR",
    "  A[Idea] --> B{Feasible?}",
    "  B -- Yes --> C[Build]",
    "  B -- No --> A",
    "```",
    "No click handlers, links or HTML in labels.",
  ].join("\n"),
};

const ORDER: VisualKind[] = ["plot", "plot3d", "chart", "figure", "diagram"];

// The instruction for these kinds only (a plain question gets none: it costs nothing and draws nothing).
// In a project the words only hint that the person may want to see something: the Manager decides. A word list cannot
// tell "a graph of the scores" from "the game's graphics", "a figure in this chat" from "the figure the player steers",
// or "the surface z = x·y" from "the surface of the lake" (Philip, 30 December 2026: a follow-up asking to add combat
// and improve the graphics was answered "The requested visualization could not be completed." and nothing was built).
// So a project keeps its planning, and a plan the Manager writes runs (chat-service.ts).
export const VISUAL_IN_PROJECT = [
  "This chat belongs to a project, so first decide what the person wants. To see something here (an explanation, a",
  "chart of figures they give you, a diagram of how something works): draw it in this reply. A change to the project's",
  "product (its graphics, a figure or scene in a game, a chart on one of its pages, a new feature): plan it for the team",
  "as usual, without a visual block. When it could be either, it is a change to the product.",
].join(" ");

export function visualFormat(kinds: readonly VisualKind[], inProject = false): string {
  const wanted = ORDER.filter((k) => kinds.includes(k));
  if (!wanted.length) return "";
  return [INTRO, ...wanted.map((k) => FORMS[k]), ...(inProject ? [VISUAL_IN_PROJECT] : [])].join("\n\n");
}

// The words shown in a reply's details: "text + interactive graph".
export function presentationLabel(kinds: readonly VisualKind[]): string | null {
  if (!kinds.length) return null;
  const names: Record<VisualKind, string> = { plot: "interactive graph", plot3d: "rotatable 3D surface", chart: "chart", figure: "figure", diagram: "flowchart" };
  return `text + ${ORDER.filter((k) => kinds.includes(k)).map((k) => names[k]).join(" or ")}`;
}


// Whether a reply holds a requested visual that the window can actually draw: the block's own form is checked the
// way the window reads it (ui/visuals.mjs), and every name in a formula must be x (and y), a slider, a function or a
// constant. A block that would only show "could not be drawn" does not count. Returns why not, or null when it does.
const FN_NAMES = new Set(["sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sinh", "cosh", "tanh", "exp", "log", "log10", "log2", "sqrt", "cbrt", "abs", "floor", "ceil", "round", "min", "max", "sign", "pow", "mod"]);
const PARAM_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,15}$/;
function formulaProblem(expr: unknown, names: string[]): string | null {
  if (typeof expr !== "string" || !expr.trim()) return "a formula is empty";
  if (expr.length > 300) return "a formula is too long";
  if (/[^\w\s.+\-*/^(),%]/.test(expr)) return `the formula "${expr.slice(0, 40)}" has characters that are not plain math`;
  let depth = 0;
  for (const ch of expr) { if (ch === "(") depth++; else if (ch === ")" && --depth < 0) break; }
  if (depth !== 0) return `the formula "${expr.slice(0, 40)}" has unbalanced parentheses`;
  for (const m of expr.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
    const name = m[0];
    const call = /^\s*\(/.test(expr.slice(m.index! + name.length));
    if (call ? !FN_NAMES.has(name) : !(names.includes(name) || name === "pi" || name === "e")) return `the formula uses "${name}", which is neither a variable nor a slider`;
  }
  return null;
}
function paramsProblem(list: unknown, reserved: string[]): { names: string[] } | { problem: string } {
  if (list === undefined) return { names: [] };
  if (!Array.isArray(list) || list.length > 4) return { problem: "its sliders could not be read" };
  const names: string[] = [];
  for (const p of list as Record<string, unknown>[]) {
    const name = typeof p?.name === "string" ? p.name.trim() : "";
    if (!PARAM_NAME.test(name) || reserved.includes(name) || FN_NAMES.has(name) || name === "pi" || name === "e" || names.includes(name)) return { problem: `the slider "${name.slice(0, 20)}" has a name that cannot be used` };
    if (typeof p.min !== "number" || typeof p.max !== "number" || !(p.max > p.min)) return { problem: `the slider "${name}" has no usable range` };
    names.push(name);
  }
  return { names };
}
function blockProblem(kind: string, body: string): string | null {
  if (kind === "figure") return /^<svg[\s>][\s\S]*<\/svg>$/i.test(body) ? null : "the figure is not an SVG drawing";
  if (kind === "mermaid") return /^(flowchart|graph|sequenceDiagram|stateDiagram(-v2)?|timeline|pie)\b/.test(body.split("\n").find((l) => l.trim() && !l.trim().startsWith("%%"))?.trim() ?? "") ? null : "the diagram is not a supported kind";
  let v: Record<string, unknown>;
  try { const data: unknown = JSON.parse(body); if (!data || typeof data !== "object" || Array.isArray(data)) return "the block is not a JSON object"; v = data as Record<string, unknown>; }
  catch { return "the block is not valid JSON"; }
  if (kind === "plot") {
    const functions = Array.isArray(v.functions) ? v.functions as Record<string, unknown>[] : typeof v.expr === "string" ? [{ expr: v.expr }] : [];
    if (!functions.length || functions.length > 4) return "the graph has no function to draw";
    const params = paramsProblem(v.params, ["x"]);
    if ("problem" in params) return params.problem;
    for (const f of functions) { const p = formulaProblem(f?.expr, ["x", ...params.names]); if (p) return p; }
    return null;
  }
  if (kind === "plot3d") {
    const params = paramsProblem(v.params, ["x", "y"]);
    if ("problem" in params) return params.problem;
    return formulaProblem(v.z, ["x", "y", ...params.names]);
  }
  const x = v.x, series = Array.isArray(v.series) ? v.series as Record<string, unknown>[] : Array.isArray(v.y) ? [{ y: v.y }] : [];
  if (!Array.isArray(x) || !x.length || !series.length) return "the chart has no data";
  if (series.some((s) => !Array.isArray(s?.y) || (s.y as unknown[]).length !== x.length || (s.y as unknown[]).some((n) => typeof n !== "number" || !Number.isFinite(n)))) return "the chart's numbers do not match its labels";
  return null;
}
export function visualProblem(text: string, kinds: readonly VisualKind[]): string | null {
  if (/<\/?(?:orqestra-plan|escape)\b/i.test(text)) return "the reply contains a plan instead of the visual";
  const allowed = new Set<string>(kinds.map((kind) => kind === "diagram" ? "mermaid" : kind));
  let why = "the reply has no visual block";
  for (const match of text.matchAll(/```(plot3d|plot|chart|figure|mermaid)[ \t]*\r?\n([\s\S]*?)\r?\n```/gi)) {
    const kind = match[1]!.toLowerCase();
    if (!allowed.has(kind)) { why = `the reply has a ${kind} block where a ${[...allowed].join(" or ")} was asked for`; continue; }
    const problem = blockProblem(kind, match[2]!.trim());
    if (!problem) return null;
    why = problem;
  }
  return why;
}
export function hasInlineVisual(text: string, kinds: readonly VisualKind[]): boolean {
  return visualProblem(text, kinds) === null;
}

// What may be shown of a reply that failed to give its visual: never a plan, internal tags, or a broken block.
export function withoutVisualPlan(text: string): string {
  return text.replace(/<orqestra-plan(?:-needed|-request)?(?:\s[^>]*)?\/>/gi, "")
    .replace(/<orqestra-plan(?:-request)?\b[^>]*>[\s\S]*?(?:<\/orqestra-plan(?:-request)?>|$)/gi, "")
    .replace(/<\/?(?:escape|orqestra-[a-z-]+)\b[^>]*>/gi, "")
    .replace(/```(plot3d|plot|chart|figure|mermaid)[ \t]*\r?\n([\s\S]*?)(?:\r?\n```|$)/gi, (block, kind: string, body: string) => blockProblem(kind.toLowerCase(), body.trim()) ? "" : block)
    .replace(/\n{3,}/g, "\n\n").trim();
}
