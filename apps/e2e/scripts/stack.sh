#!/usr/bin/env bash
# Local Supabase stack for P0 acceptance runs.  Usage: stack.sh up | down | env
# Never touches hosted Supabase: refuses unless SUPABASE_URL and DATABASE_URL are loopback.
set -euo pipefail

E2E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$E2E_DIR"
SB=(pnpm exec supabase)
KEYS="supabase/signing_keys.json"

die() { echo "stack.sh: $*" >&2; exit 1; }

host_of() { # scheme://user:pass@host:port/path -> host
  local rest="${1#*://}"; rest="${rest%%/*}"; rest="${rest##*@}"; echo "${rest%%:*}"
}
is_local() { case "$(host_of "$1")" in localhost|127.0.0.1) return 0;; *) return 1;; esac; }

gen_keys() {
  [ -f "$KEYS" ] && return 0
  node -e '
    const { generateKeyPairSync, randomUUID } = require("node:crypto");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = privateKey.export({ format: "jwk" });
    process.stdout.write(JSON.stringify([{ ...jwk, kid: randomUUID(), use: "sig", key_ops: ["sign", "verify"], alg: "ES256", ext: true }], null, 2));
  ' > "$KEYS"
  chmod 600 "$KEYS"
  echo "stack.sh: generated $KEYS (local throwaway key)" >&2
}

print_env() {
  local out
  out="$("${SB[@]}" status -o env 2>/dev/null)" || die "stack is not running (run: stack.sh up)"
  local v url anon svc db mail
  v() { printf '%s\n' "$out" | sed -n "s/^$1=\"\(.*\)\"$/\1/p" | head -1; }
  url="$(v API_URL)"; anon="$(v ANON_KEY)"; svc="$(v SERVICE_ROLE_KEY)"; db="$(v DB_URL)"; mail="$(v INBUCKET_URL)"
  [ -n "$url" ] && [ -n "$anon" ] && [ -n "$svc" ] && [ -n "$db" ] || die "incomplete status output"
  is_local "$url" || die "refusing: SUPABASE_URL host is not local"
  is_local "$db" || die "refusing: DATABASE_URL host is not local"
  [ -n "$mail" ] || mail="http://127.0.0.1:54324"
  echo "SUPABASE_URL=$url"
  echo "SUPABASE_ANON_KEY=$anon"
  echo "SUPABASE_SERVICE_ROLE_KEY=$svc"
  echo "DATABASE_URL=$db"
  echo "MAIL_URL=$mail"
}

case "${1:-}" in
  up)
    gen_keys
    "${SB[@]}" start >&2
    print_env > /dev/null
    echo "stack.sh: stack up" >&2
    ;;
  down) "${SB[@]}" stop >&2 ;;
  env) print_env ;;
  *) die "usage: stack.sh up|down|env" ;;
esac
