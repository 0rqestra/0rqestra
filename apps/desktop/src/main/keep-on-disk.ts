// The engine keeps its own checkpoint of a run, but the chat with the run's card, where it is resumed from, is in
// Chromium's storage, which is written to disk late. While a team is at work it is written out every few seconds, so a
// crash or a power cut does not take the card with it. Returns a function that stops this.
export function keepOnDisk(working: () => boolean, write: () => void, every = 5_000): () => void {
  let was = false;
  const timer = setInterval(() => {
    const now = working();
    // Once more after the last run ends: its result is the newest thing in the chat.
    if (now || was) write();
    was = now;
  }, every);
  timer.unref?.();
  return () => clearInterval(timer);
}
