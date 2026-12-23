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
