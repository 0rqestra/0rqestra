// The side drawers (Files, Checklist and Team Bridge) answer Escape like the panels in established apps. In a text box
// Escape first leaves the box, so one stray key never throws away what you typed; anywhere else in the drawer it closes
// the drawer. Nothing happens when something inside already used the key, such as a menu that closed.
const TYPING = 'input, textarea, select, [contenteditable="true"]';

export function drawerEscape(e) {
  if (e.key !== 'Escape' || e.defaultPrevented) return null;
  return e.target !== e.currentTarget && e.target?.closest?.(TYPING) ? 'leave' : 'close';
}

// When a drawer closes, focus goes back to the button that opened it, but only if focus went away with the drawer: a
// click somewhere else keeps its focus.
export function focusBackTo(opener, active, body) {
  return (!active || active === body) && opener && opener !== body && opener.isConnected ? opener : null;
}

// What a dialog focuses when it opens: what the person came to do there. A field the dialog focused itself (autoFocus)
// keeps the focus; otherwise the first field that is shown and enabled gets it, and only then the first button. Before,
// the first input or button in page order won, which in most dialogs was the Close button in the heading: typing went
// nowhere, Enter closed the dialog, and a field's own autoFocus was taken from it.
const FIELD = 'input:not([type="hidden"]), textarea, select';
const usable = (el) => !el.disabled && (typeof el.getClientRects !== 'function' || el.getClientRects().length > 0);
export function dialogFocus(dialog, active) {
  if (!dialog) return null;
  if (active && active !== dialog && dialog.contains?.(active)) return null;
  return [...dialog.querySelectorAll(FIELD)].find(usable) || [...dialog.querySelectorAll('button')].find(usable) || null;
}
