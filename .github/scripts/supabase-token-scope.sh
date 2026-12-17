#!/usr/bin/env bash
# Proves, before any Edge Function is deployed, that SUPABASE_ACCESS_TOKEN reaches Orqestra Commercial and nothing else
# we know of, and that Philip has reviewed this exact token (docs/automatisering.md). Read-only GET requests only.
#   1. Commercial: GET /v1/projects/<commercial>/functions must answer 200 (the token works where it should).
#   2. Dev and Tentify: the same request must be REFUSED (401, 403 or 404). A 200 stops; so does any other answer,
#      because it proves nothing.
#   3. GET /v1/projects: a 200 must list Commercial only. A refusal (no projects_read) is fine here only because
#      steps 2 and 4 hold.
#   4. The token's fingerprint (first 16 hex of its SHA-256) must equal the environment variable
#      SUPABASE_TOKEN_REVIEWED, which Philip sets after checking the token's scope on Supabase's Access Tokens page.
#      A new or changed token stops here and prints its fingerprint for that review. The fingerprint cannot be turned
#      back into the token.
# SUPABASE_API may point elsewhere only for the tests (tools/deploy/supabase-token-scope.test.mjs).
set -euo pipefail
: "${SUPABASE_ACCESS_TOKEN:?}"
API="${SUPABASE_API:-https://api.supabase.com}"
COMMERCIAL=pcvfhmoedimxzpvsybkh
OTHERS=(wlwspolislzdkdqukdfd stohbiwcnyrhnsvfrrhr) # Orqestra Dev, Tentify
fail() { echo "::error::$*"; exit 1; }
body="$(mktemp)"
trap 'rm -f "$body"' EXIT
status() { curl -sS -o "$body" -w '%{http_code}' --max-time 20 -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" "$API$1" || echo 000; }

code="$(status "/v1/projects/$COMMERCIAL/functions")"
[ "$code" = 200 ] || fail "the token cannot read Commercial's functions (HTTP $code)."
echo "Commercial: reachable"

for ref in "${OTHERS[@]}"; do
  code="$(status "/v1/projects/$ref/functions")"
  case "$code" in
    401|403|404) echo "$ref: refused ($code), as it must be" ;;
    200) fail "the token can read project $ref (Dev or Tentify). Delete it and make one scoped to Commercial only." ;;
    *) fail "could not prove that the token is refused for $ref (HTTP $code)." ;;
  esac
done

code="$(status /v1/projects)"
case "$code" in
  200)
    others="$(node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(!Array.isArray(p)) process.exit(3); console.log(p.map(x=>x.ref??x.id).filter(r=>r!==process.argv[2]).length)' "$body" "$COMMERCIAL")" ||
      fail "could not read the project list."
    [ "$others" = 0 ] || fail "the token can list $others project(s) besides Commercial."
    echo "project list: Commercial only" ;;
  401|403) echo "project list: not allowed for this token (no projects_read)" ;;
  *) fail "could not read the project list (HTTP $code)." ;;
esac

fingerprint="$(printf '%s' "$SUPABASE_ACCESS_TOKEN" | sha256sum | cut -c1-16)"
if [ "${SUPABASE_TOKEN_REVIEWED:-}" != "$fingerprint" ]; then
  echo "::error::this token has not been reviewed. Check on Supabase (Account > Access Tokens) that it is scoped to orqestra-commercial only, with only Edge Functions permissions and an expiry. Then set the variable SUPABASE_TOKEN_REVIEWED=$fingerprint in the environment supabase-commercial and run again."
  exit 1
fi
echo "reviewed token ($fingerprint)"
