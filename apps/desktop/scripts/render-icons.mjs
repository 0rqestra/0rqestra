// Renders the app icon from its SVG sources into the committed PNG and ICO files.
//
//   npx electron scripts/render-icons.mjs        (run from apps/desktop)
//
// It uses Electron's own Chromium to draw the SVG onto a canvas at each size (transparency is
// kept), then writes:
//   assets/icon/icon.png    1024 x 1024, used by electron-builder for macOS and Linux
//   assets/icon/icon.ico    Windows: 16, 20, 24, 32, 40, 48, 64, 128 and 256 px (PNG-compressed)
//   assets/icon/png/*.png   every rendered size, for inspection
//   ../web/site/logo.png, favicon.png   the website's logo (256 px) and favicon (32 px)
//   ../web/site/apple-touch-icon.png   180 px, the master drawn to the edges and saved without an alpha channel:
//                                      iOS rounds the corners itself and fills transparent ones with black
// Sizes up to 48 px use icon-small.svg, a heavier-weight version of the same design that stays
// legible at taskbar and title-bar sizes; larger sizes use the master icon.svg.
// No network access; nothing is downloaded.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'assets', 'icon');
const master = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
const small = fs.readFileSync(path.join(dir, 'icon-small.svg'), 'utf8');
const site = path.join(root, '..', 'web', 'site');
const SMALL_MAX = 48;
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const PNG_SIZES = [...new Set([...ICO_SIZES, 512, 1024])];

function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

// CRC-32 as PNG chunks use it.
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// A PNG with no alpha channel (8-bit RGB) from RGBA pixels, each laid on black.
function rgbPng(size, rgba) {
  const stride = 1 + size * 3;
  const rows = Buffer.alloc(size * stride);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const from = (y * size + x) * 4;
      for (let c = 0; c < 3; c += 1) rows[y * stride + 1 + x * 3 + c] = Math.round((rgba[from + c] * rgba[from + 3]) / 255);
    }
  }
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // RGB
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await window.loadURL('data:text/html,<!doctype html><title>icons</title>');
  // A PNG (base64) of the SVG at this size, or with raw, its RGBA pixels (base64).
  const render = (svg, size, raw = false) =>
    window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = ${size};
        const context = canvas.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, ${size}, ${size});
        if (!${raw}) { resolve(canvas.toDataURL('image/png').split(',')[1]); return; }
        const data = context.getImageData(0, 0, ${size}, ${size}).data;
        let text = '';
        for (let i = 0; i < data.length; i += 0x8000) text += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
        resolve(btoa(text));
      };
      image.onerror = () => reject(new Error('SVG failed to load'));
      image.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
    })`);
  const pngDir = path.join(dir, 'png');
  fs.mkdirSync(pngDir, { recursive: true });
  const rendered = new Map();
  for (const size of PNG_SIZES) {
    const png = Buffer.from(await render(size <= SMALL_MAX ? small : master, size), 'base64');
    rendered.set(size, png);
    fs.writeFileSync(path.join(pngDir, `icon-${size}.png`), png);
  }
  fs.writeFileSync(path.join(dir, 'icon.png'), rendered.get(1024));
  fs.writeFileSync(path.join(dir, 'icon.ico'), ico(ICO_SIZES.map((size) => ({ size, png: rendered.get(size) }))));
  fs.writeFileSync(path.join(site, 'logo.png'), rendered.get(256));
  fs.writeFileSync(path.join(site, 'favicon.png'), rendered.get(32));
  const edgeToEdge = master.replace(/<rect class="tile"[^>]*\/>/, '<rect class="tile" width="1024" height="1024" fill="url(#tile)"/>').replace(/<rect class="edge"[^>]*\/>/, '');
  if (edgeToEdge === master) throw new Error('icon.svg has no rect with class "tile" to draw to the edges.');
  fs.writeFileSync(path.join(site, 'apple-touch-icon.png'), rgbPng(180, Buffer.from(await render(edgeToEdge, 180, true), 'base64')));
  console.log(`Rendered ${PNG_SIZES.length} sizes; icon.ico holds ${ICO_SIZES.join(', ')} px. Wrote the website's logo, favicon and home screen icon.`);
  app.quit();
});
