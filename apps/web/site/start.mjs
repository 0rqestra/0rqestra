// The start page's message box. The message is not sent anywhere from here: it is carried to the app in window.name
// (kept on a same-origin navigation, never in a URL, cookie or request) and the app puts it in its message box, where
// the person sends it after signing in. The format is the app's (apps/desktop/src/ui/start-draft.mjs).
export const DRAFT_MARK = "orqestra-start-draft";
export const DRAFT_MAX = 8000;

export function packDraft(text, now = Date.now()) {
  const t = typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim().slice(0, DRAFT_MAX) : "";
  return t ? JSON.stringify({ [DRAFT_MARK]: 1, text: t, at: now }) : "";
}

export function startPage(doc, win) {
  const form = doc.querySelector("[data-start]");
  const box = form?.querySelector("textarea");
  if (!form || !box) return;
  const go = () => {
    const packed = packDraft(box.value);
    if (packed) win.name = packed;
    win.location.assign(form.getAttribute("action") || "/app/");
  };
  form.addEventListener("submit", (e) => { e.preventDefault(); go(); });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); }
  });
  for (const b of doc.querySelectorAll("[data-example]")) {
    b.addEventListener("click", () => { box.value = b.textContent.trim(); box.focus(); });
  }
}

if (globalThis.document) startPage(globalThis.document, globalThis);
