// Long work on a whole project in the main process, done a little at a time: between the pieces the app answers its
// windows and its agents. The work is written as a generator that yields where it may pause.
export const SLICE_MS = 12;

export function atOnce<T>(steps: Generator<void, T>): T {
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

// null when stop said so before the work was done. sliceMs: how long a piece is; 0 pauses at every step (for tests: how
// far a piece gets otherwise depends on the computer).
export async function inSlices<T>(steps: Generator<void, T>, stop: () => boolean = () => false, sliceMs = SLICE_MS): Promise<T | null> {
  let since = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() - since < sliceMs) continue;
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    if (stop()) { steps.return(undefined as never); return null; }
    since = performance.now();
  }
}
