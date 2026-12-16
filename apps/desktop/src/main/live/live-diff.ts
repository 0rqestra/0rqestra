// A line diff between what a person last saw of a file and what it is now. Plain longest-common-subsequence
// on lines (files are at most 25 MB; a text file over MAX_LINES lines is compared by a cheaper prefix/suffix
// trim, never skipped). Deterministic, no model calls.

export interface DiffLine { kind: "same" | "add" | "del"; text: string; oldLine: number | null; newLine: number | null }
export interface DiffResult { lines: DiffLine[]; added: number; removed: number; binary: boolean; tooLarge: boolean }

const MAX_LINES = 4000;
const isBinary = (b: Buffer) => b.subarray(0, 8000).includes(0);
const split = (b: Buffer) => {
  const t = b.toString("utf8");
  if (t === "") return [];
  const lines = t.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
};

export function diffLines(before: Buffer | null, after: Buffer | null): DiffResult {
  if ((before && isBinary(before)) || (after && isBinary(after))) return { lines: [], added: 0, removed: 0, binary: true, tooLarge: false };
  const a = before ? split(before) : [];
  const b = after ? split(after) : [];
  // Trim the common start and end first: most saves change a small part.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ kind: "same", text: a[i]!, oldLine: i + 1, newLine: i + 1 });
  let tooLarge = false;
  if (midA.length > MAX_LINES || midB.length > MAX_LINES) {
    tooLarge = true;
    midA.forEach((t, i) => out.push({ kind: "del", text: t, oldLine: start + i + 1, newLine: null }));
    midB.forEach((t, i) => out.push({ kind: "add", text: t, oldLine: null, newLine: start + i + 1 }));
  } else {
    const n = midA.length;
    const m = midB.length;
    const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i]![j] = midA[i] === midB[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        out.push({ kind: "same", text: midA[i]!, oldLine: start + i + 1, newLine: start + j + 1 });
        i++;
        j++;
      } else if (i < n && (j === m || table[i + 1]![j]! >= table[i]![j + 1]!)) {
        out.push({ kind: "del", text: midA[i]!, oldLine: start + i + 1, newLine: null });
        i++;
      } else {
        out.push({ kind: "add", text: midB[j]!, oldLine: null, newLine: start + j + 1 });
        j++;
      }
    }
  }
  for (let k = 0; k < a.length - endA; k++) out.push({ kind: "same", text: a[endA + k]!, oldLine: endA + k + 1, newLine: endB + k + 1 });
  return { lines: out, added: out.filter((l) => l.kind === "add").length, removed: out.filter((l) => l.kind === "del").length, binary: false, tooLarge };
}

// Only the changed lines with `context` lines around them, for a compact view.
export function hunks(d: DiffResult, context = 3): DiffLine[][] {
  const keep = new Set<number>();
  d.lines.forEach((l, i) => {
    if (l.kind === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(d.lines.length - 1, i + context); k++) keep.add(k);
  });
  const result: DiffLine[][] = [];
  let cur: DiffLine[] | null = null;
  let prev = -2;
  [...keep].sort((x, y) => x - y).forEach((i) => {
    if (i !== prev + 1 || !cur) {
      cur = [];
      result.push(cur);
    }
    cur.push(d.lines[i]!);
    prev = i;
  });
  return result;
}
