#!/usr/bin/env bash
# Puts the web app on its own domain behind Cloudflare (0rqestra-ops/docs/driftsattning-chrome.md, part C and G). Run as root on the
# droplet after deploy/install.sh (and, for staging, deploy/install.sh --staging):
#
#   bash deploy/domain.sh <domain>            writes Caddy's settings for the domain and starts the admin panel
#   bash deploy/domain.sh <domain> --check    only checks what is needed (changes nothing)
#
# Serves, all with Cloudflare's origin certificate (/etc/orqestra-web/origin.pem and .key, root, mode 600):
#   <domain>, www.<domain>   redirect to the website on app.<domain>/start/ before a draft is typed
#   app.<domain>             the web app (/app/), with the private beta's passwords from the private test
#   admin.<domain>           the admin panel (port 8811), behind Cloudflare Access and the same passwords
#   staging.<domain>         private staging (port 8812), behind Cloudflare Access and the same passwords
# Every one of them answers only requests that come through Cloudflare (its address list): a visitor who goes to
# the droplet's address directly gets no answer, so Access cannot be gone around. The visitor's own address for the
# web app's per-visitor limits comes from Cloudflare's CF-Connecting-IP header, which is trusted for that reason only.
# The old sslip.io address (/etc/caddy/orqestra-web.caddy) and the Live Event Server are left as they are.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
domain="${1:-}"
mode="${2:-}"
caddyfile=/etc/caddy/orqestra-domain.caddy
cert=/etc/orqestra-web/origin.pem
key=/etc/orqestra-web/origin.key
old=/etc/caddy/orqestra-web.caddy
say() { printf '\n== %s\n' "$*"; }
# caddy validate with the environment the caddy service gets (Live's Caddyfile uses {$LIVE_HOST} from
# /etc/default/caddy); without it the check fails although the running service is fine.
caddy_validate() { (set -a; [ ! -f /etc/default/caddy ] || . /etc/default/caddy; set +a; caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null); }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

[[ "$domain" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || fail "usage: domain.sh <domain> [--check]"
# The app's domain must not be the domain for user-generated sites (previews run model-written code there).
case "$domain" in orqestra-sites.se|*.orqestra-sites.se) fail "orqestra-sites.se is for user-generated sites only; the app uses orqestra.se";; esac
[ "$(id -u)" = 0 ] || fail "run as root"

say "Checking"
for f in "$cert" "$key"; do
  [ -f "$f" ] || fail "missing $f (Cloudflare origin certificate for $domain and *.$domain)"
done
grep -q "BEGIN CERTIFICATE" "$cert" || fail "$cert is not a certificate"
grep -q "PRIVATE KEY" "$key" || fail "$key is not a private key"
[ -d /opt/orqestra-web ] || fail "install the web app first: bash deploy/install.sh"
[ -f "$old" ] || fail "$old is missing: the private beta's passwords come from there (install.sh writes it)"
hashes=$(awk '/basic_?auth/ {on=1; next} on && /}/ {exit} on && NF == 2 && $2 ~ /^\$2/ {print "\t\t" $1 " " $2}' "$old")
[ -n "$hashes" ] || fail "no password hashes found in $old"
ranges=$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v4)
ranges6=$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v6 || true)
count=$(printf '%s\n' "$ranges" | grep -cE '^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$' || true)
[ "$count" -ge 10 ] || fail "Cloudflare's address list looks wrong ($count ranges); nothing changed"
cf=$(printf '%s %s' "$(printf '%s\n' "$ranges" | tr '\n' ' ')" "$(printf '%s\n' "$ranges6" | grep -E '^[0-9a-f:]+/[0-9]+$' | tr '\n' ' ')")
staging=no
[ -d /opt/orqestra-web-staging ] && [ -f /etc/orqestra-web/staging.env ] && staging=yes
echo "ok: certificate, $count Cloudflare ranges, passwords for $(printf '%s\n' "$hashes" | wc -l) people, staging installed: $staging"
[ "$mode" = "--check" ] && exit 0

say "Certificate for Caddy"
# Caddy reads the key as its own user: a copy only it may read.
install -d -m 750 -o root -g caddy /etc/caddy/orqestra-web
install -m 640 -o root -g caddy "$cert" /etc/caddy/orqestra-web/origin.pem
install -m 640 -o root -g caddy "$key" /etc/caddy/orqestra-web/origin.key

say "Caddy ($caddyfile)"
tmp=$(mktemp)
cat > "$tmp" <<CADDY
# Written by apps/web/deploy/domain.sh for $domain; running it again replaces this file.
# Each site handles a request in the written order (route): first the Cloudflare check, so nothing (not even the
# password prompt) answers a request that did not come through Cloudflare, then redirects, passwords and the app.
(orq_site) {
	tls /etc/caddy/orqestra-web/origin.pem /etc/caddy/orqestra-web/origin.key
	@direct not remote_ip $cf
	# Exact public files only; never let a /start/* wildcard exempt a path into the protected app.
	@guarded not path /supabase/* /start /start/ /start/config.js /start/start.mjs /start/pricing.mjs /start/site.css /start/favicon.png /start/logo.png
	log {
		output file /var/log/caddy/orqestra-domain.log {
			roll_size 10MiB
			roll_keep 5
		}
	}
}
(orq_passwords) {
	basicauth @guarded {
$hashes
	}
}
www.$domain {
	import orq_site
	route {
		abort @direct
		redir https://$domain{uri} permanent
	}
}
$domain {
	import orq_site
	route {
		abort @direct
		redir /app* https://app.$domain{uri} permanent
		redir /admin* https://admin.$domain/ permanent
		redir https://app.$domain/start{uri} 302
	}
}
app.$domain {
	import orq_site
	route {
		abort @direct
		redir / /start/ 302
		import orq_passwords
		reverse_proxy 127.0.0.1:8810 {
			header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}
		}
	}
}
admin.$domain {
	import orq_site
	route {
		abort @direct
		redir / /admin/ 302
		import orq_passwords
		reverse_proxy 127.0.0.1:8811 {
			header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}
		}
	}
}
CADDY
if [ "$staging" = yes ]; then
  cat >> "$tmp" <<CADDY
staging.$domain {
	import orq_site
	route {
		abort @direct
		import orq_passwords
		reverse_proxy 127.0.0.1:8812 {
			header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}
		}
	}
}
CADDY
fi
install -m 644 "$tmp" "$caddyfile"
rm -f "$tmp"
grep -q 'orqestra-domain.caddy' /etc/caddy/Caddyfile || echo "import $caddyfile" >> /etc/caddy/Caddyfile
caddy_validate || fail "caddy validate failed; nothing reloaded (remove $caddyfile to go back)"

say "Admin panel and staging"
cp "$here/deploy/orqestra-web-admin.service" /etc/systemd/system/orqestra-web-admin.service
[ "$staging" = yes ] && cp "$here/deploy/orqestra-web-staging.service" /etc/systemd/system/orqestra-web-staging.service
systemctl daemon-reload
systemctl enable orqestra-web-admin >/dev/null 2>&1
systemctl restart orqestra-web-admin
if [ "$staging" = yes ]; then
  systemctl enable orqestra-web-staging >/dev/null 2>&1
  systemctl restart orqestra-web-staging
fi
systemctl reload caddy

say "Checking that they answer on this machine"
for p in 8810 8811 $([ "$staging" = yes ] && echo 8812); do
  ok=no
  for _ in $(seq 1 20); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$p/"; then ok=yes; break; fi
    sleep 1
  done
  [ "$ok" = yes ] || fail "port $p does not answer (journalctl -u orqestra-web*)"
  echo "ok: 127.0.0.1:$p"
done
say "Done: https://$domain, https://app.$domain, https://admin.$domain$([ "$staging" = yes ] && echo ", https://staging.$domain"). Each answers only through Cloudflare."
