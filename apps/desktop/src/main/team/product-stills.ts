// A still of a running app, taken from its live box in the tree, so the box can show what the app is while it is
// stopped. Only pixels the window already shows are taken (no page is loaded for it), and the picture stays on this
// computer: userData/product-stills, never the project's folder, never sent anywhere.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type StillBox = { x: number; y: number; width: number; height: number };
type StillImage = { isEmpty(): boolean; getSize(): { width: number; height: number }; resize(options: { width: number }): StillImage; toJPEG(quality: number): Buffer };
// The window's webContents (Electron): only what is needed here, so the web app (which has no capturePage) says no.
export type StillSender = { capturePage?: (rect: StillBox) => Promise<StillImage>; getZoomFactor?: () => number };

// Wide enough for the box at any zoom of the tree, small enough to read in one go.
export const STILL_WIDTH = 480;

// Where a product's still is kept: one file per project and product, named by a hash of the product's id (which can be
// a folder path).
export function stillFile(base: string, projectId: unknown, productId: unknown): string | null {
  if (typeof projectId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) return null;
  if (typeof productId !== "string" || !productId || productId.length > 300) return null;
  return path.join(base, "product-stills", projectId, `${createHash("sha256").update(productId).digest("hex").slice(0, 32)}.jpg`);
}

// The box on the page in CSS pixels, as whole numbers within the window's plausible size, or null.
export function stillBox(rect: unknown): StillBox | null {
  if (!rect || typeof rect !== "object") return null;
  const r = rect as Partial<Record<keyof StillBox, unknown>>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : Number.NaN);
  const box = { x: n(r.x), y: n(r.y), width: n(r.width), height: n(r.height) };
  if (Object.values(box).some(Number.isNaN)) return null;
  if (box.x < 0 || box.y < 0 || box.width < 40 || box.height < 20 || box.width > 2400 || box.height > 1600) return null;
  return box;
}

// Takes the box from the window (in its own pixels: CSS pixels times the window's zoom) and keeps it as a JPEG.
export async function saveStill(sender: StillSender | null | undefined, file: string | null, rect: unknown): Promise<boolean> {
  const box = stillBox(rect);
  if (!file || !box || typeof sender?.capturePage !== "function") return false;
  const zoom = (typeof sender.getZoomFactor === "function" && sender.getZoomFactor()) || 1;
  const image = await sender.capturePage({ x: Math.round(box.x * zoom), y: Math.round(box.y * zoom), width: Math.round(box.width * zoom), height: Math.round(box.height * zoom) });
  if (!image || image.isEmpty()) return false;
  const small = image.getSize().width > STILL_WIDTH ? image.resize({ width: STILL_WIDTH }) : image;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, small.toJPEG(82));
  return true;
}

// The kept still as a data address for an <img>, or null when there is none.
export function readStill(file: string | null): string | null {
  if (!file) return null;
  try {
    return `data:image/jpeg;base64,${fs.readFileSync(file).toString("base64")}`;
  } catch {
    return null;
  }
}
