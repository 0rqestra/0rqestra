// `npm start` on macOS runs the generic Electron.app from node_modules, so the Dock and the menu bar showed
// "Electron" and Electron's icon. This gives that dev copy the app's name (Orqestra Dev, or the flavor's name)
// and icon before it starts. An installed app already has both from electron-builder; this is for source runs.
//
// It edits node_modules/electron/dist/Electron.app/Contents (Info.plist and the .icns) and nothing else.
// Do not re-sign the bundle: Electron's download carries a linker signature that covers only the executable,
// so the edits leave it valid, and a new signature would make macOS ask for Keychain access before the app can
// read its safeStorage key (saved API keys), stalling startup until someone answers. Reinstalling electron
// (npm ci) undoes the edits. Nothing happens on other systems, or when the bundle is already right.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Same rule as src/main/flavor.ts: a commercial build's own name, otherwise Orqestra Dev.
export function flavorName(raw) {
  if (raw && raw.flavor === "commercial") return typeof raw.name === "string" && /^[A-Za-z0-9 ]{1,40}$/.test(raw.name) ? raw.name : "Orqestra";
  return "Orqestra Dev";
}

// iconutil's file names for each size it needs, and the PNG in assets/icon/png that fills it.
export const ICONSET = [
  ["icon_16x16.png", 16], ["icon_16x16@2x.png", 32],
  ["icon_32x32.png", 32], ["icon_32x32@2x.png", 64],
  ["icon_128x128.png", 128], ["icon_128x128@2x.png", 256],
  ["icon_256x256.png", 256], ["icon_256x256@2x.png", 512],
  ["icon_512x512.png", 512], ["icon_512x512@2x.png", 1024],
];

function plist(file, key) {
  try {
    return execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, file], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function setPlist(file, key, value) {
  const verb = plist(file, key) === null ? `Add :${key} string ${value}` : `Set :${key} ${value}`;
  execFileSync("/usr/libexec/PlistBuddy", ["-c", verb, file]);
}

function main() {
  if (process.platform !== "darwin") return;
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(desktop, "app-flavor.json"), "utf8"));
  } catch {
    // no app-flavor.json: Orqestra Dev
  }
  const name = flavorName(raw);
  const binary = createRequire(path.join(desktop, "package.json"))("electron");
  const bundle = path.resolve(binary, "..", "..", "..");
  const info = path.join(bundle, "Contents", "Info.plist");
  if (!bundle.endsWith(".app") || !fs.existsSync(info)) return;

  const iconFile = plist(info, "CFBundleIconFile") || "electron.icns";
  const icns = path.join(bundle, "Contents", "Resources", iconFile.endsWith(".icns") ? iconFile : `${iconFile}.icns`);
  const pngDir = path.join(desktop, "assets", "icon", "png");
  const marker = path.join(bundle, "Contents", "Resources", ".orqestra-icon");
  const iconStamp = String(fs.statSync(path.join(pngDir, "icon-1024.png")).mtimeMs);
  const nameDone = plist(info, "CFBundleName") === name && plist(info, "CFBundleDisplayName") === name;
  const iconDone = fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === iconStamp;
  if (nameDone && iconDone) return;

  setPlist(info, "CFBundleName", name);
  setPlist(info, "CFBundleDisplayName", name);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "orq-icon-"));
  try {
    const set = path.join(work, "app.iconset");
    fs.mkdirSync(set);
    for (const [file, size] of ICONSET) fs.copyFileSync(path.join(pngDir, `icon-${size}.png`), path.join(set, file));
    execFileSync("/usr/bin/iconutil", ["-c", "icns", set, "-o", icns]);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  fs.writeFileSync(marker, iconStamp);

  // Let the Dock and Finder see the new name and icon instead of a cached copy.
  const now = new Date();
  fs.utimesSync(bundle, now, now);
  const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  try {
    execFileSync(lsregister, ["-f", bundle], { stdio: "ignore" });
  } catch {
    // only a cache refresh
  }
  console.log(`macOS dev app: named "${name}" with the Orqestra icon (${path.relative(process.cwd(), bundle)})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
