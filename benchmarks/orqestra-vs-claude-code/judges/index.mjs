// The judges: a Claude judge and a GPT judge for the blinded pairwise comparison and the requirement rubric, behind
// one interface, so the tests use a fake one. A real judge runs only with --real-judges: it sends anonymised
// screenshots and text to Claude Code or Codex on the person's subscription. Without any judge flag nothing is judged,
// and the report says so; the fake judge's numbers are marked MOCK and never count as a result.
//
//   judge.compare({ prompt, kind, a: { images, text }, b: { images, text }, workDir }) -> { winner: "A" | "B" | "tie", reason }
//   judge.requirements({ prompt, kind, requirements: [{ id, text }], evidence: { images, text, facts }, workDir })
//     -> { scores: [{ id, score: 0 | 1 | 2, evidence }], extras: [string] }
import fs from "node:fs";
import path from "node:path";
import { decodePng, imageStats } from "../grader/product/png.mjs";
import { claudeJudge, gptJudge } from "./real.mjs";

export const REAL_JUDGES_REFUSAL = "Real judges send screenshots to Claude and GPT on your subscriptions. Run them only with --real-judges (see KORNING.md).";

// How much there is to see in a side's pictures, and how much text: the fake judge's whole taste. Deterministic and
// the same whichever side a product is on, so the pipeline (both orders, the mapping back, the aggregation) can be
// tested without a model.
function richness(side) {
  let score = 0;
  for (const f of side.images ?? []) {
    try { const s = imageStats(decodePng(fs.readFileSync(f))); score += s.busy * 50 + s.std; } catch { /* not a PNG */ }
  }
  return score + Math.min(50, (side.text ?? "").length / 200);
}

export function fakeJudge(name = "fake") {
  return {
    name, mock: true,
    async compare({ a, b }) {
      const ra = richness(a), rb = richness(b);
      return Math.abs(ra - rb) < 0.5 ? { winner: "tie", reason: "fake judge: as rich as each other" } : { winner: ra > rb ? "A" : "B", reason: `fake judge: richness ${ra.toFixed(1)} vs ${rb.toFixed(1)}` };
    },
    async requirements({ requirements, evidence }) {
      const f = evidence.facts ?? {};
      const score = f.started && !f.blank && (f.respondsToInput || !f.visual) ? 2 : f.started ? 1 : 0;
      return { scores: requirements.map((r) => ({ id: r.id, score, evidence: `fake judge: started ${Boolean(f.started)}, blank ${Boolean(f.blank)}` })), extras: [] };
    },
  };
}

// The judges a round uses. real: the --real-judges flag; fake: --fake-judges (tests and dry runs). exec: replaces the
// CLI runner of a real judge (tests). Returns [] when neither is asked for.
export function createJudges(config, { real = false, fake = false, exec = null } = {}) {
  if (real && fake) throw new Error("Choose --real-judges or --fake-judges, not both.");
  if (fake) return [fakeJudge("fake-claude"), fakeJudge("fake-gpt")];
  if (!real) return [];
  const j = config.judges ?? {};
  return [claudeJudge(j.claude ?? {}, exec), gptJudge(j.gpt ?? {}, exec)];
}

// A real judge refuses to start unless the caller passed the flag on (run-suite.mjs does, only with --real-judges).
export function assertRealJudges(flag) {
  if (!flag) throw new Error(REAL_JUDGES_REFUSAL);
}

// Copies a side's pictures into a blind folder under neutral names (A1.png, B3.png), so no path, arm or tool name
// reaches a judge. Returns the new paths.
export function blindCopy(images, dir, label) {
  fs.mkdirSync(dir, { recursive: true });
  return images.map((src, i) => {
    const to = path.join(dir, `${label}${i + 1}${path.extname(src) || ".png"}`);
    fs.copyFileSync(src, to);
    return to;
  });
}
