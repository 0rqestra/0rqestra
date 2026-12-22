import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The Caddy settings deploy/domain.sh writes for the web app's own domain (checked with a real Caddy by hand; CI has
// none): every site answers only through Cloudflare, before anything else, and the private parts need a password.
const here = path.dirname(fileURLToPath(import.meta.url));
const script = fs.readFileSync(path.join(here, '../deploy/domain.sh'), 'utf8');
const caddy = [...script.matchAll(/cat >+ "\$tmp" <<CADDY\n([\s\S]*?)\nCADDY\n/g)].map((m) => m[1]).join('\n');
const site = (name) => {
  const start = caddy.indexOf(`\n${name} {`);
  if (start < 0) return null;
  let depth = 0;
  for (let i = caddy.indexOf('{', start); i < caddy.length; i++) {
    if (caddy[i] === '{') depth++;
    if (caddy[i] === '}' && --depth === 0) return caddy.slice(start, i + 1);
  }
  return null;
};

describe('the domain settings for Caddy', () => {
  const sites = { 'www.$domain': false, $domain: false, 'app.$domain': true, 'admin.$domain': true, 'staging.$domain': true };
  for (const [name, private_] of Object.entries(sites)) {
    it(`${name}: the Cloudflare check comes first${private_ ? ', then a password' : ''}`, () => {
      const block = site(name);
      expect(block).not.toBeNull();
      expect(block).toMatch(/import orq_site/);
      const steps = block.slice(block.indexOf('route {')).split('\n').map((l) => l.trim()).filter(Boolean);
      expect(steps[1]).toBe('abort @direct');
      expect(block.includes('import orq_passwords')).toBe(private_);
      if (private_) expect(block.indexOf('import orq_passwords')).toBeLessThan(block.indexOf('reverse_proxy') < 0 ? Infinity : block.indexOf('reverse_proxy'));
    });
  }
  it('uses the origin certificate, trusts the visitor address only from Cloudflare, and keeps /supabase/* free of the password', () => {
    expect(caddy).toMatch(/tls \/etc\/caddy\/orqestra-web\/origin\.pem \/etc\/caddy\/orqestra-web\/origin\.key/);
    expect(caddy).toMatch(/@direct not remote_ip \$cf/);
    expect(caddy).toMatch(/@guarded not path \/supabase\/\*/);
    const proxies = [...caddy.matchAll(/reverse_proxy [^\n]+\{\n([^\n]*)\n/g)];
    expect(proxies.length).toBe(3); // The main domain redirects before the person writes; only app/admin/staging proxy.
    for (const m of proxies) expect(m[1]).toMatch(/header_up X-Forwarded-For \{http\.request\.header\.CF-Connecting-IP\}/);
  });
  it('sends each private site to its own instance', () => {
    expect(site('app.$domain')).toMatch(/127\.0\.0\.1:8810/);
    expect(site('admin.$domain')).toMatch(/127\.0\.0\.1:8811/);
    expect(site('staging.$domain')).toMatch(/127\.0\.0\.1:8812/);
  });
});
