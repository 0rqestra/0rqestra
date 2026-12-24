import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import crypto from 'node:crypto';

const ui = new URL('./', import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, ui), 'utf8');

describe('the interface font', () => {
  it('is Inter, served by the app itself, with the system font as the fallback', () => {
    const look = read('look.css');
    const faces = look.match(/@font-face\{[^}]*\}/g) || [];
    expect(faces).toHaveLength(4);
    for (const face of faces) {
      expect(face).toContain('font-family:"Inter"');
      expect(face).toContain('font-display:swap');
      expect(face).toMatch(/src:url\("fonts\/inter-latin(-ext)?-opsz-(normal|italic)\.woff2"\) format\("woff2"\)/);
      // Only the subsets a page needs are loaded.
      expect(face).toMatch(/unicode-range:U\+/);
    }
    expect(look).toMatch(/--look-sans:"Inter",system-ui,/);
  });

  it('no longer names fonts the app does not ship', () => {
    for (const name of ['look.css', 'boot.css', 'app.css', 'shell.css', 'livechat.css']) {
      expect(read(name)).not.toMatch(/Anthropic Sans|Anthropic Serif|Styrene|Copernicus|Tiempos/);
    }
  });

  it('ships the files the provenance note lists, unchanged, with their license', () => {
    const provenance = read('fonts/PROVENANCE.md');
    const rows = [...provenance.matchAll(/\| (inter-[a-z-]+\.woff2) \| ([0-9a-f]{64}) \|/g)];
    expect(rows).toHaveLength(4);
    for (const [, file, sum] of rows) {
      const bytes = fs.readFileSync(new URL(`fonts/${file}`, ui));
      expect(crypto.createHash('sha256').update(bytes).digest('hex')).toBe(sum);
      expect(read('look.css')).toContain(`fonts/${file}`);
    }
    expect(read('fonts/INTER-LICENSE.txt')).toContain('SIL Open Font License, Version 1.1');
  });

  it('is copied next to the built interface, where look.css looks for it', () => {
    const build = fs.readFileSync(new URL('../../scripts/build-ui.mjs', ui), 'utf8');
    expect(build).toContain("fs.readdirSync(path.join(src, 'fonts')).filter((f) => f.endsWith('.woff2'))");
    expect(build).toContain("path.join(outdir, 'fonts', file)");
    expect(build).toContain("path.join(outdir, 'INTER-LICENSE.txt')");
  });

  it('sets the greeting in a bold, slightly smaller heading', () => {
    expect(read('look.css')).toMatch(/\.welcome-hello h2\{[^}]*font-weight:650;font-size:36px;letter-spacing:-\.02em/);
  });
});
