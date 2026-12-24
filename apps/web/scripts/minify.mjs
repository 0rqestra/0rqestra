// The interface is minified for the web only (the desktop app reads it from disk): app.js goes from 3.1 MB to about
// 1.8 MB, and from about 560 KB to 400 KB with compression. Function and class names are kept, since some code reads
// them. The licence notices of the bundled libraries stay in THIRD-PARTY-LICENSE.txt beside it.
import fs from "node:fs";
import path from "node:path";
import { minifySync } from "vite";

export const HEADER = "/* 0rqestra interface. Third-party notices: THIRD-PARTY-LICENSE.txt */";

export function minifyCode(name, code) {
  const names = { function: true, class: true };
  const result = minifySync(name, code, { compress: { keepNames: names }, mangle: { keepNames: names } });
  if (result.errors?.length) throw new Error(`Could not minify ${name}: ${result.errors.map((e) => e.message).join("; ")}`);
  return `${HEADER}\n${result.code}`;
}

export function minifyInterface(file) {
  fs.writeFileSync(file, minifyCode(path.basename(file), fs.readFileSync(file, "utf8")));
}
