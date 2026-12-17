// Trafikskyddet (supabase/migrations/20261217100000_traffic_guard.sql) är kört i Commercial. Inget som körs
// efter det får skriva över det. Testet läser varje SQL-fil som kan köras mot en databas (migrations, deploy,
// proposed) och kräver att den som definierar om en av skyddets funktioner behåller skyddet.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const GUARD = "20261217100000";
const dirs = ["supabase/migrations", "supabase/deploy", "supabase/proposed"];
const files = dirs.flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".sql")).map((f) => `${d}/${f}`));
const stamp = (f) => (path.basename(f).match(/(\d{14})_/) ?? [])[1] ?? "";

// Det skyddet består av, per funktion: det som måste stå kvar i en ny definition.
const MUST = {
  "public.append_work_event": ["private.work_event_critical(", "'work:critical', 600", "raise exception 'rate_limited'", "'stored', false", "'retry_after_ms'", "interval '15 seconds'"],
  "private.append_workspace_event": ["p_kind <> 'workspace.version'", "private.send_limited("],
  "private.announce_member_tree_change": ["private.send_limited("],
};
// Hjälpfunktionerna och räknetabellen får bara ändras av skyddet självt och dess tillbakarullning.
const HELPERS = ["private.traffic_take", "private.send_limited", "private.work_event_critical", "private.ms_to_next_minute", "private.traffic_report", "private.traffic_counts"];

// Filer som definierade funktionerna innan skyddet fanns. De är redan körda överallt och körs inte igen.
const BEFORE = ["supabase/migrations/20261201202041_member_trees.sql", "supabase/migrations/20261203220000_workspace_sync.sql"];
// Förslag som skrevs före skyddet och skulle ta bort det. De får ligga kvar i proposed/ som historik men
// aldrig flyttas till migrations/ eller deploy/. Ersatt av supabase/proposed/20261218100000_work_log_cleanup.sql.
const SUPERSEDED = ["20261216090000_stop_workspace_log_loop.sql"];

function definitions(sql) {
  const out = [];
  const re = /create\s+(?:or\s+replace\s+)?function\s+([a-z_]+\.[a-z_]+)\s*\(/gi;
  let m;
  while ((m = re.exec(sql))) {
    const body = sql.slice(m.index).match(/\$\$([\s\S]*?)\$\$/);
    out.push({ name: m[1].toLowerCase(), body: body?.[1] ?? "" });
  }
  return out;
}

describe("trafikskyddet skrivs inte över", () => {
  it("hittar skyddet och filerna", () => {
    expect(files).toContain(`supabase/migrations/${GUARD}_traffic_guard.sql`);
    expect(files.length).toBeGreaterThan(40);
  });

  for (const f of files) {
    const name = path.basename(f);
    if (name.startsWith("rollback-")) continue;
    const sql = fs.readFileSync(path.join(root, f), "utf8");
    const defs = definitions(sql).filter((d) => d.name in MUST);
    const isGuard = stamp(f) === GUARD;

    if (SUPERSEDED.includes(name)) {
      it(`${f}: ersatt förslag ligger bara i proposed/`, () => {
        expect(f.startsWith("supabase/proposed/")).toBe(true);
      });
      continue;
    }
    if (BEFORE.includes(f)) continue;

    if (defs.length) {
      it(`${f}: definierar om skyddets funktioner först efter skyddet`, () => {
        expect(isGuard || stamp(f) > GUARD).toBe(true);
      });
      for (const d of defs) {
        it(`${f}: ${d.name} behåller skyddet`, () => {
          for (const needle of MUST[d.name]) expect(d.body, `${d.name} saknar ${needle}`).toContain(needle);
        });
      }
    }
    if (!isGuard) {
      it(`${f}: rör inte skyddets hjälpfunktioner`, () => {
        for (const h of HELPERS) {
          const re = new RegExp(`(create\\s+(or\\s+replace\\s+)?(function|table)|drop\\s+(function|table)|alter\\s+(function|table))\\s+(if\\s+(not\\s+)?exists\\s+)?${h.replace(".", "\\.")}\\b`, "i");
          expect(re.test(sql), `${f} ändrar ${h}`).toBe(false);
        }
      });
    }
  }

  it("det ersatta förslaget skulle verkligen ta bort skyddet (därför får det inte köras)", () => {
    const sql = fs.readFileSync(path.join(root, "supabase/proposed", SUPERSEDED[0]), "utf8");
    const work = definitions(sql).find((d) => d.name === "public.append_work_event");
    expect(work?.body).not.toContain("private.work_event_critical(");
    expect(work?.body).toContain("'limited', true");
  });
});
