// Judging for the product suite, after the generic graders: (c) requirement coverage, a rubric built from the prompt's
// own clauses and scored 0/1/2 with evidence by every judge; (d) the scope-creep list; (e) the blinded pairwise
// comparison: anonymised pictures (or text, for kinds that are not shown in a browser), both orders, every judge. The
// votes of one pair are combined into one share, so one pair counts once in the statistics (lib/stats.mjs).
import fs from "node:fs";
import path from "node:path";
import { blindCopy } from "../judges/index.mjs";
import { productImages } from "../grader/product/grade-product.mjs";
import { rng } from "./stats.mjs";

// The rubric: one line per clause of the prompt (the task file lists them), the same for every arm.
export const rubricFor = (task) => task.requirements.map((r) => ({ id: r.id, text: r.text }));

// What a judge sees of one run: pictures for visual kinds, and the product's text that grading kept next to the run
// (product-text.txt: a document's own text, else the files and their first lines).
export function evidenceFor(task, run) {
  const images = task.visual ? productImages(run.dir, run.grade) : [];
  const file = path.join(run.dir, "product-text.txt");
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8").slice(0, 40_000) : "";
  return { images, text, facts: run.grade?.facts ?? {} };
}

// (c) and (d): every judge scores every clause; a clause's score is the judges' mean, and coverage is the share of the
// full score (0–1). extras: the features any judge saw that the prompt did not ask for.
export async function judgeRequirements({ task, run, judges, workDir }) {
  const evidence = evidenceFor(task, run);
  const blind = { ...evidence, images: blindCopy(evidence.images, workDir, "P") };
  const requirements = rubricFor(task);
  const byJudge = [];
  for (const j of judges) {
    try { byJudge.push({ judge: j.name, mock: j.mock, ...(await j.requirements({ prompt: task.prompt, kind: task.kind, requirements, evidence: blind, workDir })) }); }
    catch (e) { byJudge.push({ judge: j.name, mock: j.mock, error: String(e?.message ?? e).slice(0, 300), scores: [], extras: [] }); }
  }
  const clauses = requirements.map((r) => {
    const s = byJudge.map((b) => b.scores?.find((x) => x.id === r.id)?.score).filter((x) => [0, 1, 2].includes(x));
    return { id: r.id, text: r.text, score: s.length ? s.reduce((a, b) => a + b, 0) / s.length : null, votes: s.length };
  });
  const scored = clauses.filter((c) => c.score !== null);
  return {
    mock: judges.some((j) => j.mock), judges: byJudge, clauses,
    coverage: scored.length ? scored.reduce((a, c) => a + c.score, 0) / (2 * scored.length) : null,
    extras: [...new Set(byJudge.flatMap((b) => b.extras ?? []))],
    externalHosts: evidence.facts.externalHosts ?? [],
  };
}

// The pairs to compare for one task: every run of one arm against every run of another ("all"), or run n against run n
// ("matched"). A pair only counts runs that were graded.
export function buildPairs(runsByArm, { pairing = "all" } = {}) {
  const arms = Object.keys(runsByArm).sort();
  const pairs = [];
  for (let i = 0; i < arms.length; i++) for (let j = i + 1; j < arms.length; j++) {
    const A = runsByArm[arms[i]], B = runsByArm[arms[j]];
    for (const a of A) for (const b of B) {
      if (pairing === "matched" && a.n !== b.n) continue;
      pairs.push({ id: `${arms[i]}-${a.n}_vs_${arms[j]}-${b.n}`, left: a, right: b });
    }
  }
  return pairs;
}

// One pair: both orders, every judge. A vote maps A/B back to the arms; an order's pictures are blind copies in their
// own folder (names A1.png, B2.png). share: the left run's part of the votes (a tie is half). Judges that disagree with
// themselves across the two orders show position bias, counted in `flips`.
export async function judgePair({ task, pair, judges, workDir, seed = 1 }) {
  const left = evidenceFor(task, pair.left), right = evidenceFor(task, pair.right);
  const votes = [];
  let flips = 0;
  // Which order goes first is drawn, so a judge's memory of an earlier request cannot follow the arms.
  const orders = rng(seed)() < 0.5 ? ["LR", "RL"] : ["RL", "LR"];
  for (const [ji, j] of judges.entries()) {
    const mine = [];
    for (const order of orders) {
      const [a, b] = order === "LR" ? [left, right] : [right, left];
      // A neutral folder name: neither the arms nor the judges are named where a judge can see it.
      const dir = path.join(workDir, `j${ji + 1}-${order}`);
      fs.mkdirSync(dir, { recursive: true });
      const blind = (side, label) => ({ images: blindCopy(side.images, dir, label), text: side.text && !task.visual ? side.text : "" });
      let v;
      try { v = await j.compare({ prompt: task.prompt, kind: task.kind, a: blind(a, "A"), b: blind(b, "B"), workDir: dir }); }
      catch (e) { v = { winner: null, reason: String(e?.message ?? e).slice(0, 300) }; }
      const winner = v.winner === "tie" ? "tie" : v.winner === "A" ? (order === "LR" ? "left" : "right") : v.winner === "B" ? (order === "LR" ? "right" : "left") : null;
      mine.push(winner);
      votes.push({ judge: j.name, mock: j.mock, order, winner, reason: v.reason });
    }
    if (mine.length === 2 && mine[0] && mine[1] && mine[0] !== mine[1]) flips += 1;
  }
  const counted = votes.filter((v) => v.winner);
  const share = counted.length ? counted.reduce((s, v) => s + (v.winner === "left" ? 1 : v.winner === "tie" ? 0.5 : 0), 0) / counted.length : null;
  return {
    id: pair.id, a: pair.left.arm, an: pair.left.n, b: pair.right.arm, bn: pair.right.n, share,
    winner: share === null ? null : share > 0.5 ? pair.left.arm : share < 0.5 ? pair.right.arm : "tie",
    votes, flips, mock: judges.some((j) => j.mock),
  };
}
