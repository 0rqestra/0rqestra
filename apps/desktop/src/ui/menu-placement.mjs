// Where the open menu goes: fixed on the window, beside its button, always fully inside the window
// (8 px margin), flipped above the button when there is no room below, and scrolling when it is taller.
export function placeMenu(button, menu, view) {
  const m = 8;
  const width = Math.min(menu.width, view.width - 2 * m);
  const left = Math.max(m, Math.min(button.right - width, view.width - width - m));
  const below = view.height - button.bottom - m;
  const above = button.top - m;
  const up = menu.height > below && above > below;
  const maxHeight = Math.max(120, up ? above - 4 : below - 4);
  const height = Math.min(menu.height, maxHeight);
  const top = up ? Math.max(m, button.top - 4 - height) : Math.min(button.bottom + 4, view.height - m - height);
  return { left: Math.round(left), top: Math.round(top), width: Math.round(width), maxHeight: Math.round(maxHeight) };
}

// A right-click opens the menu at the pointer: a point treated as a button whose right edge is one menu width
// further on, so placeMenu puts the menu's left edge at the pointer (and still keeps it inside the window).
export function pointerAnchor(x, y, width) {
  return { left: x, right: x + width, top: y, bottom: y };
}

// Local folder, computer access, GitHub checkout and direct Canvas download run in the installed desktop app.
export function showLocalProjectActions(web = false) {
  return !web;
}
