// Scope check: tasks in a plan that bring in a whole kind of feature the user never asked for.
//
// A plan for "a 3D racing game with AI opponents" came back with a WebSocket server, accounts and lobbies, and the
// run spent its time there instead of on the graphics and the driving. The plan rules say to build only what was
// asked (providers/history.ts SCOPE_PLAN_RULE); this is the app's own check of that, by words, for every kind of
// product. It reads the tasks' titles, goals and file names, and a category counts as asked for when the user's own
// words (never the plan's) mention it, or when the project already has it (earlier runs built it).
//
// Pure, with no Node imports: the window imports it too (ui/plan-scope.mjs), to hold a plan that would start by
// itself and to show the findings on the plan card.

export type ScopeCategory = "multiplayer" | "accounts" | "payments" | "server" | "database" | "admin" | "analytics" | "notifications" | "translations";

export interface ScopeFinding {
  taskId: string;
  taskTitle: string;
  category: ScopeCategory;
  // For people: "Multiplayer or online play".
  label: string;
  // The words in the task that matched, at most three, as written there (lower case).
  words: string[];
}

// The parts of a task the check reads. Both the engine's PlanTask and the window's parsed plan have them.
export interface ScopeTask { id: string; title: string; goal: string; deliverables?: string[] }

interface Category {
  id: ScopeCategory;
  label: string;
  // Words in a task that bring the feature in.
  task: RegExp[];
  // Words in the user's request that ask for it (broader: a false "asked" only lets a task through).
  request: RegExp[];
  // Other categories whose mention in the request also allows this one (a multiplayer game needs a server).
  allowedBy?: ScopeCategory[];
}

// A word list as one pattern. "word" is a whole word, "stem*" any word that starts so (Swedish compounds such as
// "inloggningssida"); a space or hyphen inside matches a space, a hyphen or nothing. Letters are Unicode letters, so
// å, ä and ö count as part of a word.
function words(...list: string[]): RegExp {
  const part = (w: string) => {
    const stem = w.endsWith("*");
    const body = (stem ? w.slice(0, -1) : w).split(/[\s-]+/).map((x) => x.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("[\\s-]?");
    return `(?<![\\p{L}\\p{N}_])${body}${stem ? "[\\p{L}\\p{N}]*" : "(?![\\p{L}\\p{N}_])"}`;
  };
  return new RegExp(list.map(part).join("|"), "giu");
}

const CATEGORIES: Category[] = [
  {
    id: "multiplayer",
    label: "Multiplayer or online play",
    task: [
      words("multiplayer", "multi player", "online play", "online mode", "play online", "online match*", "online race*", "online game*", "lobby", "lobbies", "lobbyn", "lobbyer", "matchmak*", "websocket*", "web socket*", "socket.io", "netcode", "net code", "peer to peer", "p2p", "webrtc", "game server*", "realtime sync*", "real time sync*", "network sync*", "networked", "room code*", "flerspel*", "spela online", "online läge*", "nätverksspel*", "realtidssynk*"),
    ],
    request: [
      words("multiplayer", "multi player", "online*", "lobby*", "friend*", "other players", "another player", "two players", "2 players", "pvp", "versus", "co op", "coop", "split screen", "network*", "websocket*", "lan", "realtime", "real time", "flerspel*", "kompis*", "vän", "vänner*", "andra spelare", "två spelare", "2 spelare", "mot varandra", "delad skärm", "nätverk*", "realtid*"),
    ],
  },
  {
    id: "accounts",
    label: "Sign-in and user accounts",
    task: [
      words("sign in", "signin", "sign up", "signup", "log in", "login*", "logout", "log out", "registration", "user registration", "auth", "authentication", "authenticat*", "oauth", "jwt", "password*", "user account*", "player account*", "accounts", "user profile*", "player profile*", "player identit*", "user identit*", "identity server*", "identity service*", "session token*", "inlogg*", "logga in", "logga ut", "registrering*", "konto", "kontot", "konton", "kontona", "användarkonto*", "spelarkonto*", "lösenord*", "användarprofil*"),
    ],
    request: [
      words("sign in", "signin", "sign up", "signup", "log in", "login*", "account*", "password*", "auth*", "member*", "profile*", "register*", "user account*", "logga in", "inlogg*", "konto", "kontot", "konton", "användarkonto*", "lösenord*", "medlem*", "profil*", "registrer*"),
    ],
  },
  {
    id: "payments",
    label: "Payments and checkout",
    task: [
      words("payment*", "checkout", "stripe", "paypal", "klarna", "swish", "billing", "subscription plan*", "paid subscription*", "subscription payment*", "monthly subscription*", "in app purchase*", "real money", "credit card*", "card payment*", "invoice*", "betalning*", "betala", "kassa", "kassan", "prenumeration*", "faktur*", "kortbetalning*"),
    ],
    request: [
      words("pay*", "buy*", "purchase*", "shop*", "store", "webshop", "web shop", "checkout", "price*", "pricing", "sell*", "subscri*", "premium", "stripe", "paypal", "klarna", "swish", "e commerce", "ecommerce", "cart", "donat*", "invoice*", "billing", "order*", "betal*", "köp*", "butik*", "kassa*", "pris*", "sälj*", "prenumer*", "varukorg*", "faktur*", "beställ*"),
    ],
  },
  {
    id: "server",
    label: "A backend server or API",
    task: [
      // Not a dev, local or static server for previewing a page, and not a browser API (Web Audio API, Gamepad API).
      /(?<![\p{L}\p{N}_])(?<!(?:dev|development|local|static|preview|web|file)[\s-])(?:servers?|servern|servrar|serverless)(?![\p{L}\p{N}_])/giu,
      words("backend", "back end", "rest api", "api endpoint*", "api route*", "api server", "backend api", "json api", "graphql", "endpoint*", "express server*", "express app*", "express.js", "expressjs", "fastify", "koa", "http server", "node server", "cloud function*", "edge function*", "serverdel*", "serverkod*"),
    ],
    request: [
      words("server*", "servern", "servrar", "backend*", "back end", "api*", "endpoint*", "sync*", "share*", "shared", "booking*", "book", "reservation*", "chat*", "host*", "deploy*", "webhook*", "node", "express", "scrape*", "proxy", "synk*", "dela", "delad*", "delat", "boka", "bokning*", "chatt*", "publicer*"),
    ],
    allowedBy: ["multiplayer", "accounts", "payments", "database", "notifications", "analytics"],
  },
  {
    id: "database",
    label: "A database",
    task: [
      words("database*", "databas*", "sql", "sqlite", "postgres*", "mysql", "mongo*", "supabase", "firebase", "firestore", "prisma", "redis", "dynamodb", "db"),
      /\.sql(?![\p{L}\p{N}_])/giu,
    ],
    request: [
      words("database*", "databas*", "sql*", "db", "postgres*", "mysql", "mongo*", "supabase", "firebase", "backend*", "server*", "sync*", "synk*", "share*", "shared", "dela", "delad*", "booking*", "bokning*", "boka", "records"),
    ],
    allowedBy: ["accounts", "payments", "multiplayer", "analytics"],
  },
  {
    id: "admin",
    label: "An admin page or dashboard",
    task: [
      // A car's dashboard or a game's HUD is not one: only an admin or analytics dashboard counts.
      words("admin*", "back office", "backoffice", "cms", "content management", "control panel", "moderation*", "admin dashboard", "analytics dashboard", "adminpanel*", "kontrollpanel*", "administratör*"),
    ],
    request: [
      words("admin*", "dashboard*", "manage*", "management", "moderat*", "cms", "back office", "backoffice", "owner*", "staff", "hantera*", "instrumentpanel*", "kontrollpanel*", "översikt*", "personal*", "ägare"),
    ],
  },
  {
    id: "analytics",
    label: "Analytics or tracking",
    task: [
      // Not "tracking" alone: a racing track, camera tracking and lap-time tracking are ordinary work.
      words("analytics", "google analytics", "posthog", "mixpanel", "plausible", "amplitude", "event tracking", "user tracking", "usage tracking", "tracking pixel*", "page views", "pageview*", "ab test*", "a/b test*", "cookie consent", "cookie banner*", "användarspårning*", "besöksstatistik*", "spårningspixel*"),
    ],
    request: [
      words("analytic*", "track*", "statistic*", "stats", "metric*", "measure*", "insight*", "posthog", "conversion*", "visitor*", "telemetry", "a/b", "ab test*", "spår*", "statistik*", "mät*", "konvertering*", "besök*", "cookie*"),
    ],
  },
  {
    id: "notifications",
    label: "Push notifications or e-mail",
    task: [
      // In-app messages and toasts are ordinary UI: only push, e-mail and SMS count.
      words("push notification*", "push message*", "web push", "email notification*", "e mail notification*", "send email*", "send e mail*", "sends email*", "email service", "newsletter*", "sms", "pushnotis*", "e postutskick*", "nyhetsbrev*", "mejlutskick*", "skicka e post", "skicka mejl*", "sms utskick*"),
    ],
    request: [
      words("notif*", "push*", "remind*", "email*", "e mail*", "mail*", "newsletter*", "sms", "alert*", "notis*", "påminn*", "mejl*", "e post*", "nyhetsbrev*", "meddela*"),
    ],
  },
  {
    id: "translations",
    label: "Translations into other languages",
    task: [
      // Not "translation" alone: moving an object in 3D is a translation too.
      words("i18n", "l10n", "internationali*", "localization", "localisation", "multilingual", "multi language", "language switch*", "language selector*", "language picker*", "other languages", "several languages", "multiple languages", "translation files", "translation file", "ui translations", "översätt*", "flerspråk*", "språkstöd*", "språkval*", "språkväljare*"),
      /(?<![\p{L}\p{N}_])translat(?:e|ed|ing)\s+(?:the\s+)?(?:ui|text|texts|interface|app|site|page|game|menu|menus|strings|content)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])translat(?:e|ed|ing)\s+(?:it\s+)?in(?:to)?\s+(?:english|swedish|german|french|spanish|finnish|norwegian|danish|other)(?![\p{L}\p{N}_])/giu,
    ],
    request: [
      words("translat*", "language*", "multilingual", "i18n", "locali*", "english", "swedish", "översätt*", "språk*", "flerspråk*", "engelsk*", "svensk*"),
    ],
  },
];

// "no accounts", "without a server", "utan inloggning": a feature named only to say it is not there.
const NEGATION = /(?:[\p{L}]+n['’]t|(?<![\p{L}\p{N}_])(?:no|not|without|never|nor|instead of|rather than|utan|ingen|inget|inga|inte|aldrig|ej|istället för|i stället för)(?![\p{L}\p{N}_]))[^.,;:!?()\n]{0,24}$/iu;

function matches(patterns: RegExp[], text: string): string[] {
  const found: string[] = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const m of text.matchAll(pattern)) {
      if (NEGATION.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
      found.push(m[0].toLowerCase().replace(/\s+/g, " "));
    }
  }
  return found;
}

// File names read as words: "server/lobby.js" is "server lobby js", so "lobby" and "server" count.
const taskText = (task: ScopeTask) => [task.title, task.goal, ...(task.deliverables ?? []).map((d) => d.replace(/[/\\._]/g, " "))].join("\n");

// The categories the user's words (or what the project already has) ask for.
export function askedFor(request: string, existing = ""): Set<ScopeCategory> {
  const said = `${request}\n${existing}`;
  const direct = new Set(CATEGORIES.filter((c) => matches(c.request, said).length > 0 || matches(c.task, said).length > 0).map((c) => c.id));
  const allowed = new Set(direct);
  for (const c of CATEGORIES) if (c.allowedBy?.some((id) => direct.has(id))) allowed.add(c.id);
  return allowed;
}

// The tasks that bring in a kind of feature the user did not ask for, one finding per task and category, in plan order.
// request: every message the user wrote that led to this plan (their own words, never the plan's brief or the app's
// automatic messages). existing: what the project already has (earlier runs' task titles and files), so changing a
// server that is already there is not new scope.
export function unaskedFeatures(plan: { tasks: ScopeTask[] }, request: string, existing = ""): ScopeFinding[] {
  const allowed = askedFor(request, existing);
  const findings: ScopeFinding[] = [];
  for (const task of plan.tasks) {
    const text = taskText(task);
    for (const c of CATEGORIES) {
      if (allowed.has(c.id)) continue;
      const found = [...new Set(matches(c.task, text))];
      if (found.length) findings.push({ taskId: task.id, taskTitle: task.title, category: c.id, label: c.label, words: found.slice(0, 3) });
    }
  }
  return findings;
}

// The findings by category, for the plan card and the message to the Manager: [{ label, tasks: ["t3", "t4"] }].
export function scopeGroups(findings: ScopeFinding[]): { category: ScopeCategory; label: string; tasks: { id: string; title: string }[] }[] {
  const groups = new Map<ScopeCategory, { category: ScopeCategory; label: string; tasks: { id: string; title: string }[] }>();
  for (const f of findings) {
    const g = groups.get(f.category) ?? { category: f.category, label: f.label, tasks: [] };
    if (!g.tasks.some((t) => t.id === f.taskId)) g.tasks.push({ id: f.taskId, title: f.taskTitle });
    groups.set(f.category, g);
  }
  return [...groups.values()];
}

// The app's message to the Manager when a plan brings in what the user did not ask for (sent once per request).
// Tasks are not dropped by the app: other tasks may depend on them, so the Manager plans again and keeps what the
// rest needs.
export function scopeReplanText(findings: ScopeFinding[]): string {
  const lines = scopeGroups(findings).map((g) => `- ${g.label}: ${g.tasks.map((t) => `${t.id} “${t.title}”`).join(", ")}`);
  return [
    "The plan adds things I did not ask for:",
    ...lines,
    "Plan again without them: build only what I asked for and what it needs to work well, and spend the effort on making that excellent. Put these in the brief's notAsked. Keep every other task, changed so nothing depends on what is left out. If my own words do ask for one of them, keep it and quote those words.",
  ].join("\n");
}
