#!/usr/bin/env bash
# On the worker machine, as root: previews behind Cloudflare (docs/molnproduktion.md, section 5, option A).
#   bash preview-cloudflare.sh <preview-domain>
# Needs Cloudflare's origin certificate in /etc/orqestra/preview-origin.pem and .key (root, mode 600), made in
# Cloudflare (SSL/TLS -> Origin Server) for *.<domain> and <domain>. Installs Caddy, serves *.<domain> on 443 with that
# certificate and passes it to the preview server on 127.0.0.1:8080, and opens 443 only to Cloudflare's addresses, so
# nobody reaches the machine around Cloudflare. Running it again updates the configuration and the address list.
set -euo pipefail
domain=${1:-}
[[ "$domain" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || { echo "usage: preview-cloudflare.sh <preview-domain>" >&2; exit 2; }
# Previews run model-written code: never on the app's domain (orqestra.se) or under it.
case "$domain" in orqestra.se|*.orqestra.se) echo "the preview domain must be separate from the app's domain (orqestra.se), e.g. orqestra-sites.se" >&2; exit 2;; esac
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 2; }
cert=/etc/orqestra/preview-origin.pem
key=/etc/orqestra/preview-origin.key
for f in "$cert" "$key"; do
  [ -f "$f" ] || { echo "missing $f (Cloudflare origin certificate)" >&2; exit 1; }
  chown root:root "$f"
  chmod 600 "$f"
done
grep -q "BEGIN CERTIFICATE" "$cert" || { echo "$cert is not a certificate" >&2; exit 1; }
grep -q "PRIVATE KEY" "$key" || { echo "$key is not a private key" >&2; exit 1; }

# Cloudflare's addresses, from Cloudflare (IPv4 only: IPv6 is off on this machine).
ranges=$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v4)
count=$(printf '%s\n' "$ranges" | grep -cE '^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$' || true)
[ "$count" -ge 10 ] || { echo "Cloudflare's address list looks wrong ($count ranges); nothing changed" >&2; exit 1; }

command -v caddy >/dev/null || { apt-get update -q && apt-get install -y -q caddy; }
# Caddy reads the key as its own user: a copy only it may read.
install -d -m 750 -o root -g caddy /etc/caddy/orqestra
install -m 640 -o root -g caddy "$cert" /etc/caddy/orqestra/origin.pem
install -m 640 -o root -g caddy "$key" /etc/caddy/orqestra/origin.key
cat > /etc/caddy/Caddyfile <<CADDY
{
	admin off
	auto_https off
}
*.$domain:443, $domain:443 {
	tls /etc/caddy/orqestra/origin.pem /etc/caddy/orqestra/origin.key
	reverse_proxy 127.0.0.1:8080
}
CADDY
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable --now caddy
systemctl reload caddy

# 443 only from Cloudflare: remove earlier 443 rules, then allow each range.
while ufw status numbered | grep -qE '\] 443/tcp'; do
  n=$(ufw status numbered | grep -E '\] 443/tcp' | head -1 | sed -E 's/^\[ *([0-9]+)\].*/\1/')
  ufw --force delete "$n" >/dev/null
done
while read -r r; do
  [ -n "$r" ] && ufw allow proto tcp from "$r" to any port 443 comment cloudflare >/dev/null
done <<< "$ranges"
echo "Previews on *.$domain: Caddy on 443 with the origin certificate, 443 open to $count Cloudflare ranges only."
