import { atOnce } from "../slices";
import { exportsOf, isCode, mentions, resolveImport } from "./execution";

// New files that nothing in the product uses: a feature that was built and approved on its own, but never imported by the
// app or linked from a page. Every task can pass while the product is unchanged, so the run checks it at the end, in code
// (runner.ts connect). References are followed from where the product starts (pages, package.json, main files); a test
// that uses a file does not make it part of the product.
//
// A missed file is better than a wrong one: a name that could mean the file counts as a use, and nothing is reported
// when the product has no known start or loads files by a name put together while it runs.

export interface UnusedFile { path: string; onlyTests: boolean }
export interface UnusedResult { unused: UnusedFile[]; entries: string[]; live: Set<string>; unread: number }

const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
const stem = (p: string) => p.replace(/\.[a-z0-9]+$/, "");
const base = (p: string) => p.split("/").pop()!;

const STYLE = /\.(css|scss|sass|less)$/;
const COMPONENT = /\.(vue|svelte)$/;
const PAGE = /\.(html?|ejs|hbs|handlebars|erb|twig|liquid|jinja2?|njk|pug|astro|mdx|php)$/;
const OTHER = /\.(py|rb|go|java|kt|cs|rs|swift)$/;
const CONFIG = /(^|\/)(package\.json|dockerfile|procfile|makefile|[^/]+\.config\.[a-z]+|\.[^/]+rc(\.[a-z]+)?)$|\.(json|ya?ml|toml|webmanifest|sh)$/;
const LOCK = /(^|\/)(package-lock\.json|[^/]*[.-]lock(\.[a-z]+)?)$/;
const TEST = /(^|\/)(tests?|__tests__|__mocks__|specs?|e2e|cypress|playwright|fixtures?)\/|[._-](test|spec|stories|bench|fixture|mock|stub)s?\.[a-z]+$|(^|\/)(test[_-]|fake-|mock-|stub-)[^/]+$/;
const PATH_EXT = /\.(m?js|cjs|jsx|tsx?|mts|cts|vue|svelte|css|scss|sass|less)$/;

// Files that start on their own: by their name, or because a tool runs everything in the folder.
const STARTS = /(^|\/)([\w-]+-)?(main|server|cli|worker|sw|service-worker|background|content|popup|preload|electron|middleware|instrumentation|handler|lambda|entry[\w.-]*)\.[a-z]+$/;
const TOP_STARTS = /^((apps|packages)\/[^/]+\/)?((src|app|client|server|public|lib|web|frontend|backend)\/)*(index|app)\.[a-z]+$/;
const RUN_BY_TOOL = /(^|\/)(migrations?|seeds?|scripts?|tools?|bin|examples?|commands|cron|jobs|functions|public|static|\.storybook)\/|^api\//;
// With file-based routing, a file in these folders is a page or an endpoint without anyone importing it.
const FILE_ROUTING = /"(next|nuxt|astro|gatsby|expo-router|vike|nitropack|h3|umi|@sveltejs\/kit|@remix-run\/[\w-]+|@react-router\/[\w-]+|@tanstack\/router-[\w-]+|@solidjs\/start|@builder\.io\/qwik-city|@redwoodjs\/[\w-]+|@fastify\/autoload|unplugin-vue-router|vite-plugin-pages)"\s*:/;
const ROUTED = /(^|\/)(pages|app|routes|api|layouts|plugins|composables|components|middleware)\//;
// A module loaded by a name made at run time, or by a pattern: what is used cannot be read from the source.
const LOADS_BY_PATTERN = /import\.meta\.glob|require\.context|\b(?:import|require)\s*\(\s*(?:[^"'`\s)]|`[^`]*\$\{)/;
// A script somebody runs by hand.
const BY_HAND = /^#!|\bprocess\.argv\b|\brequire\.main\b|\bimport\.meta\.main\b/;
const NODE_BUILTIN = /["'](?:node:[\w/]+|fs|path|os|child_process|readline)["']/;

const connectable = (p: string) => (isCode(p) || STYLE.test(p) || COMPONENT.test(p)) && !/\.d\.[cm]?ts$/.test(p) && !/(^|\/)types?(\/|\.)/.test(p);
const readable = (p: string) => !LOCK.test(p) && (connectable(p) || isCode(p) || PAGE.test(p) || OTHER.test(p) || CONFIG.test(p));

const SPECIFIER = /\b(?:from|import|require)\s*\(?\s*["'`]([^"'`\n]+)["'`]|@(?:import|use|forward)\s+(?:url\(\s*)?["']?([^"'\s;)]+)/g;
const RELATIVE = /^(?:\.{1,2}|[@~#]|\$lib)\//;

// Without comments: a commented-out import is not a use. A "/*" inside a word or a string (accept="image/*") is no comment.
function ownText(file: string, content: string): string {
  const text = content.replace(/<!--[\s\S]*?-->/g, " ");
  if (!connectable(file)) return text;
  const code = text.replace(/(^|[\s;,(){}[\]>=])\/\*[\s\S]*?\*\//g, "$1 ");
  return STYLE.test(file) ? code : code.replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

// Everything in a file that names another project file: an import, or a path written anywhere in it.
function namesIn(text: string, config: boolean): { imports: string[]; paths: string[] } {
  const imports = [...text.matchAll(SPECIFIER)].map((m) => (m[1] ?? m[2])!);
  const paths = (text.match(/[@~#$\w./-]+/g) ?? []).map((t) => t.replace(/(?!^)#.*$/, "")).filter((t) => t.length < 300 && (RELATIVE.test(t) || PATH_EXT.test(t.toLowerCase())));
  // A build config may put the path together itself: shim("crypto") for src/shims/crypto.ts.
  if (config) paths.push(...[...text.matchAll(/["'`]([\w./-]+)["'`]/g)].map((m) => m[1]!));
  return { imports, paths };
}

// Whether a run made anything this check judges.
export const makesParts = (created: Iterable<string>): boolean => [...created].map(norm).some((f) => connectable(f) && !TEST.test(f));

// A larger file is a bundle or data: it is searched for the new files' names, not read as source.
const SOURCE_CHARS = 2_000_000;

export interface UnusedInput { files: string[]; read: (p: string) => string | null; created: ReadonlySet<string>; late?: () => boolean }
export const unusedFiles = (o: UnusedInput): UnusedResult => atOnce(unusedSteps(o));

// Files are read one at a time and only what they name is kept, so the size of the project does not set the memory used.
export function* unusedSteps(o: UnusedInput): Generator<void, UnusedResult> {
  const none: UnusedResult = { unused: [], entries: [], live: new Set(), unread: 0 };
  const created = new Set([...o.created].map(norm));
  const real = new Map(o.files.map((f) => [norm(f), f]));
  const all = new Set(real.keys());
  if (!makesParts(created)) return none;
  const isConfig = (f: string) => CONFIG.test(f);

  // Files by the last part of their name; an index file also by its folder's name.
  const named = new Map<string, string[]>();
  for (const f of all) {
    if (!connectable(f)) continue;
    const s = stem(f);
    for (const key of new Set([base(s), ...(base(s) === "index" && s.includes("/") ? [s.split("/").at(-2)!] : [])])) { const same = named.get(key); if (same) same.push(f); else named.set(key, [f]); }
  }
  const targets = (from: string, name: string, loose: boolean): string[] => {
    const n = norm(name).replace(/^\.\/(?=\.\.?\/)/, "");
    if (/^\.\.?\//.test(n)) {
      const exact = resolveImport(from, n, all) ?? [".vue", ".svelte", ".css", ".scss"].map((e) => resolveImport(from, n + e, all)).find(Boolean);
      if (exact) return [exact];
    }
    const wanted = stem(PATH_EXT.test(n) ? n : `${n}.x`).split("/").filter((p) => p && !/^(?:\.{1,2}|[@~#]|\$lib)$/.test(p)).join("/");
    if (!wanted) return [];
    return (named.get(base(wanted)) ?? []).filter((f) => {
      if (STYLE.test(n) !== STYLE.test(f) && PATH_EXT.test(n)) return false;
      const s = stem(f).replace(/\/index$/, base(wanted) === "index" ? "/index" : "");
      return loose || s === wanted || s.endsWith(`/${wanted}`) || wanted.endsWith(`/${s}`);
    });
  };
  const uses = new Map<string, Set<string>>();
  const mine = new Map<string, string>();
  const parts = [...created].filter((f) => all.has(f) && connectable(f));
  const name = mentions(parts);
  let routing = false;
  let unread = 0;
  for (const f of all) {
    if (!readable(f)) continue;
    if (o.late?.()) { unread += 1; continue; }
    yield;
    const content = o.read(real.get(f)!);
    if (content === null) continue;
    if (content.length > SOURCE_CHARS && !created.has(f)) { uses.set(f, new Set(!name || name.test(content) ? parts : [])); continue; }
    const t = ownText(f, content);
    if ((isCode(f) || COMPONENT.test(f)) && !isConfig(f) && !TEST.test(f) && LOADS_BY_PATTERN.test(t)) return none;
    if (created.has(f)) mine.set(f, t);
    if (base(f) === "package.json" && FILE_ROUTING.test(t)) routing = true;
    const { imports, paths } = namesIn(t, isConfig(f));
    // A page or a config file may name the built file (dist/cart.js for src/cart.ts): its name is enough.
    const loose = PAGE.test(f) || OTHER.test(f) || isConfig(f);
    uses.set(f, new Set([...imports.flatMap((i) => targets(f, i, false)), ...paths.flatMap((p) => targets(f, p, loose))].filter((x) => x !== f)));
  }

  // An unread file may be the one that uses the new part: then nothing is said about any of them.
  if (unread) return { ...none, unread };
  const product = [...uses.keys()].filter((f) => !TEST.test(f));
  const byConfig = new Set(product.filter(isConfig).flatMap((f) => [...uses.get(f)!]).filter((f) => !TEST.test(f)));
  const starts = (f: string) => PAGE.test(f) || byConfig.has(f) || (connectable(f) && (STARTS.test(f) || TOP_STARTS.test(f) || (routing && ROUTED.test(f))));
  const entry = product.filter((f) => !isConfig(f) && starts(f));
  if (!entry.length) return none;
  const follow = (from: string[]): Set<string> => {
    const seen = new Set(from);
    for (const f of seen) for (const t of uses.get(f) ?? []) if (!TEST.test(t)) seen.add(t);
    return seen;
  };
  const alone = (f: string) => {
    if (RUN_BY_TOOL.test(f)) return true;
    const t = mine.get(f) ?? "";
    return BY_HAND.test(t) || (isCode(f) && exportsOf(t).module === "none" && NODE_BUILTIN.test(t));
  };
  // What was in the project before this run is not this run's to judge: it counts as used.
  const live = follow(product.filter((f) => !created.has(f) || !connectable(f) || isConfig(f) || starts(f) || alone(f)));
  const loose = product.filter((f) => created.has(f) && connectable(f) && !live.has(f));
  // A file that only another unused file needs comes along when that one is connected: only the outermost are named.
  const outer = loose.filter((f) => !loose.some((g) => g !== f && uses.get(g)?.has(f)));
  const reached = follow(outer);
  for (const f of loose) if (!reached.has(f)) { outer.push(f); for (const r of follow([f])) reached.add(r); }
  const tests = [...uses.keys()].filter((f) => TEST.test(f));
  const order = [...entry].sort((a, b) => Number(!/(^|\/)index\.html?$/.test(a)) - Number(!/(^|\/)index\.html?$/.test(b)) || a.split("/").length - b.split("/").length);
  return {
    unused: outer.map((f) => ({ path: real.get(f)!, onlyTests: tests.some((t) => uses.get(t)?.has(f)) })),
    // Where the product starts, nearest first: the files a feature can be connected from.
    entries: [...follow(order)].filter((f) => !STYLE.test(f) && !loose.includes(f)).map((f) => real.get(f)!),
    live,
    unread: 0,
  };
}
