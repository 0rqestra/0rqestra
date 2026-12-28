// Copies text, and says truthfully whether it worked, so a button never says "Copied" when nothing was copied.
//
// The desktop window may not write the clipboard itself: main.ts grants it only the preview's and the microphone's
// permissions, so the browser's own write is refused there ("Write permission denied"). The main process copies
// instead (chat:copy). The web app runs that same channel in the page, where it cannot tell whether the browser
// refused, so the web uses the browser's clipboard directly and gets a real answer.
export async function copyText(text, {
  web = Boolean(globalThis.window?.__ORQESTRA_WEB__),
  bridge = globalThis.window?.orqestra?.chat?.copy,
  clipboard = globalThis.navigator?.clipboard,
} = {}) {
  const value = String(text ?? '');
  try {
    if (!web && typeof bridge === 'function') return (await bridge(value)) !== false;
    if (typeof clipboard?.writeText !== 'function') return false;
    await clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}
