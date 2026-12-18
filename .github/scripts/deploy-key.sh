# Sourced by web-remote.sh and worker-remote.sh. write_key <file> writes the private deploy key from $KEY to <file>
# and checks it before any connection. A key that went through a copy (DigitalOcean's console, a browser form) can
# come back with Windows line ends, indented lines, with its lines joined by spaces, or without its BEGIN and END lines
# (only the body copied; the body of an OpenSSH key starts with "openssh-key-v1" in base64); those are undone here, since
# none of them changes the key. Anything else stops with a description of the key's shape (line count, whether the
# BEGIN and END lines are there, which line ends it had) and never any of its content.
write_key() {
  local file="$1" text
  text="$(printf '%s\n' "$KEY" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d')"
  # One line with BEGIN and END: the lines were joined by spaces.
  if [ "$(printf '%s\n' "$text" | wc -l)" -eq 1 ] && [[ "$text" =~ ^(-----BEGIN\ [A-Z ]+-----)\ (.+)\ (-----END\ [A-Z ]+-----)$ ]]; then
    text="$(printf '%s\n' "${BASH_REMATCH[1]}"; printf '%s\n' "${BASH_REMATCH[2]}" | tr ' ' '\n'; printf '%s' "${BASH_REMATCH[3]}")"
  fi
  # Only the body: an OpenSSH key's body begins with the magic "openssh-key-v1\0", b3BlbnNzaC1rZXktdjEA in base64.
  if ! printf '%s\n' "$text" | grep -q -- '-----BEGIN ' && [[ "$text" == b3BlbnNzaC1rZXktdjEA* ]]; then
    text="$(printf '%s\n%s\n%s' '-----BEGIN OPENSSH PRIVATE KEY-----' "$text" '-----END OPENSSH PRIVATE KEY-----')"
  fi
  (umask 077; printf '%s\n' "$text" > "$file")
  chmod 600 "$file"
  if ! ssh-keygen -y -f "$file" > "$file.pub" 2>/dev/null; then
    local lines crs begin=no end=no
    lines="$(printf '%s\n' "$KEY" | wc -l | tr -d ' ')"
    crs="$(printf '%s' "$KEY" | tr -cd '\r' | wc -c | tr -d ' ')"
    printf '%s\n' "$text" | head -n1 | grep -q '^-----BEGIN OPENSSH PRIVATE KEY-----$' && begin=yes
    printf '%s\n' "$text" | tail -n1 | grep -q '^-----END OPENSSH PRIVATE KEY-----$' && end=yes
    echo "::error::The deploy key in this environment is not a readable private key (it has $lines lines, $crs carriage returns; BEGIN line: $begin, END line: $end). Nothing was sent. Store it again (tools/deploy/bootstrap-ci.sh --console)."
    return 1
  fi
  # The public half's fingerprint and comment are not secret; they show which key this is.
  echo "deploy key: $(ssh-keygen -lf "$file.pub")"
}
