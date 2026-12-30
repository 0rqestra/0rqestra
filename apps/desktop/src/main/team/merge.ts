// A three-way merge by lines, for an agent's file that changed while the agent worked: the version the agent read
// (base), the file it answered with (mine) and the file as it is now (theirs). Changes to different lines are both
// kept; changes to the same or touching lines are a conflict, which the agent is asked about with both versions.
// Nothing is ever chosen by guessing, and a file too long to compare here is a conflict too.

const MAX_LINES = 4000;

export interface Conflict { mine: string; theirs: string }
export type MergeResult = { ok: true; content: string } | { ok: false; conflicts: Conflict[] };

// The base lines [from, to) replaced by `lines`.
interface Hunk { from: number; to: number; lines: string[] }

// What turns base into next, as hunks of base lines, from the longest common subsequence.
function hunks(base: string[], next: string[]): Hunk[] {
  const n = base.length;
  const m = next.length;
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) lcs[i]![j] = base[i] === next[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  }
  const out: Hunk[] = [];
  let open: Hunk | null = null;
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === next[j]) {
      open = null;
      i += 1;
      j += 1;
      continue;
    }
    if (!open) out.push((open = { from: i, to: i, lines: [] }));
    if (i < n && (j === m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      i += 1;
      open.to = i;
    } else {
      open.lines.push(next[j]!);
      j += 1;
    }
  }
  return out;
}

const lf = (s: string) => s.replace(/\r\n/g, "\n");

// The base lines [from, to) as one side has them.
function side(base: string[], own: Hunk[], from: number, to: number): string[] {
  const out: string[] = [];
  let at = from;
  for (const h of own) {
    out.push(...base.slice(at, h.from), ...h.lines);
    at = h.to;
  }
  out.push(...base.slice(at, to));
  return out;
}

export function merge3(base: string, mine: string, theirs: string): MergeResult {
  // The file keeps the line endings it has now.
  const eol = theirs.includes("\r\n") ? "\r\n" : "\n";
  const [b, m, t] = [lf(base), lf(mine), lf(theirs)];
  const done = (text: string): MergeResult => ({ ok: true, content: text.replace(/\n/g, eol) });
  if (m === t || m === b) return done(t);
  if (t === b) return done(m);
  const [bl, ml, tl] = [b.split("\n"), m.split("\n"), t.split("\n")];
  if (Math.max(bl.length, ml.length, tl.length) > MAX_LINES) return { ok: false, conflicts: [{ mine: m, theirs: t }] };
  const all = [...hunks(bl, ml).map((h) => ({ h, mine: true })), ...hunks(bl, tl).map((h) => ({ h, mine: false }))]
    .sort((x, y) => x.h.from - y.h.from || x.h.to - y.h.to);
  const out: string[] = [];
  const conflicts: Conflict[] = [];
  let at = 0;
  for (let k = 0; k < all.length; ) {
    // Hunks that overlap or touch are decided together.
    const group = [all[k]!];
    const from = all[k]!.h.from;
    let to = all[k]!.h.to;
    for (k += 1; k < all.length && all[k]!.h.from <= to; k += 1) {
      group.push(all[k]!);
      to = Math.max(to, all[k]!.h.to);
    }
    const mineOwn = group.filter((g) => g.mine).map((g) => g.h);
    const theirOwn = group.filter((g) => !g.mine).map((g) => g.h);
    const a = side(bl, mineOwn, from, to);
    const c = side(bl, theirOwn, from, to);
    out.push(...bl.slice(at, from));
    if (!theirOwn.length) out.push(...a);
    else if (!mineOwn.length || a.join("\n") === c.join("\n")) out.push(...c);
    else conflicts.push({ mine: a.join("\n"), theirs: c.join("\n") });
    at = to;
  }
  if (conflicts.length) return { ok: false, conflicts };
  out.push(...bl.slice(at));
  return done(out.join("\n"));
}

// The conflicting places, shortened for the agent that resolves them.
export function conflictText(path: string, conflicts: Conflict[], max = 3000): string {
  const clip = (s: string) => (s.length > max / 2 ? `${s.slice(0, max / 2)}…` : s);
  return conflicts
    .slice(0, 4)
    .map((c, i) => [`Conflict ${i + 1} in ${path}.`, "Your version of these lines:", clip(c.mine), "The version in the project now:", clip(c.theirs)].join("\n"))
    .join("\n\n")
    .slice(0, max * 2);
}
