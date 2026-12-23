// What the preview's "More" menu holds for a product. The header keeps what people use all the time: Select, Reload,
// Fullscreen and Close (and the kind and Stop for an app). Everything else is in this menu: the width, the project
// folder and, for a running app, its log, the browser and a restart.
export const WIDTHS = [['desktop', 'Desktop', 'desktop'], ['tablet', 'Tablet', 'grid'], ['phone', 'Phone', 'phone']];

// frame: the product is shown as a page in the preview frame. live: the app is starting or running. running: it
// answers. container: it runs in Docker (so it has an address to open). folder: this window can open the project folder.
export function previewMenu({ isApp = false, kind = 'web', frame = true, live = false, running = false, container = false, device = 'desktop', landscape = false, log = false, folder = false } = {}) {
  const items = [];
  if (frame && kind !== 'mobile-web') for (const [width, label, icon] of WIDTHS) items.push({ id: `width-${width}`, group: 'Width', width, label, icon, checked: device === width });
  if (isApp && kind === 'mobile-web') items.push({ id: 'rotate', label: landscape ? 'Turn to portrait' : 'Turn to landscape', icon: 'retry' });
  if (isApp && live && kind !== 'api') items.push({ id: 'log', label: log ? 'Hide the log' : 'Show the log', icon: 'code' });
  if (isApp && running && container) items.push({ id: 'browser', label: 'Open in your browser', icon: 'link' });
  if (isApp && live) items.push({ id: 'restart', label: 'Restart the app', icon: 'refresh' });
  if (folder) items.push({ id: 'folder', label: 'Open project folder', icon: 'folder' });
  return items;
}
