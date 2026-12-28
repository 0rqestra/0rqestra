// The app's window opens where the person left it: the same size and place, and maximized if it was (full screen
// comes back as maximized). It is kept on this computer next to the zoom (window.json). A place that is no longer on
// any screen, after a screen was unplugged or its resolution lowered, is not used: the window then opens at its
// default size, centred, as on the first start.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowPlace {
  bounds: Rect;
  maximized: boolean;
}

// Smaller than this is not a window anyone meant to keep.
export const MIN_WIDTH = 480;
export const MIN_HEIGHT = 360;
// How much of the strip along the top must be on one screen, so that the window can be grabbed and moved.
const GRAB_HEIGHT = 32;
const GRAB_WIDTH = 120;

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function parseWindowPlace(raw: unknown): WindowPlace | null {
  if (!raw || typeof raw !== "object") return null;
  const { bounds, maximized } = raw as { bounds?: Record<string, unknown>; maximized?: unknown };
  if (!bounds || typeof bounds !== "object") return null;
  const { x, y, width, height } = bounds;
  if (!isNumber(x) || !isNumber(y) || !isNumber(width) || !isNumber(height)) return null;
  if (width < MIN_WIDTH || height < MIN_HEIGHT || width > 20_000 || height > 20_000) return null;
  return { bounds: { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }, maximized: maximized === true };
}

function overlap(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

// Where the saved window goes on the screens there are now (their work areas, without the taskbar or the menu bar),
// or null to open it at the default place. A window larger than its screen is shrunk to fit and moved onto it.
export function placeOnScreens(place: WindowPlace | null, screens: readonly Rect[]): WindowPlace | null {
  if (!place) return null;
  const { bounds } = place;
  const top: Rect = { x: bounds.x, y: bounds.y, width: bounds.width, height: GRAB_HEIGHT };
  const screen = screens
    .filter((area) => overlap(top, area) >= GRAB_WIDTH * GRAB_HEIGHT)
    .sort((a, b) => overlap(bounds, b) - overlap(bounds, a))[0];
  if (!screen) return null;
  const width = Math.min(bounds.width, screen.width);
  const height = Math.min(bounds.height, screen.height);
  const x = Math.min(Math.max(bounds.x, screen.x), screen.x + screen.width - width);
  const y = Math.min(Math.max(bounds.y, screen.y), screen.y + screen.height - height);
  return { bounds: { x, y, width, height }, maximized: place.maximized };
}

interface WindowLike {
  getNormalBounds(): Rect;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  on(event: "close", listener: () => void): unknown;
}

// Saves the window's place when it closes. The normal bounds are the ones it had before it was maximized or minimized.
export function rememberPlace(window: WindowLike, save: (place: WindowPlace) => void): void {
  window.on("close", () => {
    const place = parseWindowPlace({ bounds: window.getNormalBounds(), maximized: window.isMaximized() || window.isFullScreen() });
    if (place) save(place);
  });
}
