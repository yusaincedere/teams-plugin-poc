#!/usr/bin/env bash
# Updates this server to a given commit and rolls back if the new version isn't healthy. Same method as Ocak.
#   remote-deploy.sh <40-character commit SHA>
# As a forced command in authorized_keys the SHA arrives in $SSH_ORIGINAL_COMMAND, and the key can run nothing else.
# The line ANTHROPIC_API_KEY=... may be piped in; it goes into summary.env and is never printed.
set -euo pipefail

# main() is read completely before it runs, so the script can update its own file.
main() {
  local sha=${1:-${SSH_ORIGINAL_COMMAND:-}} previous
  if [[ ! $sha =~ ^[0-9a-f]{40}$ ]]; then echo "Usage: remote-deploy.sh <40-character commit SHA>" >&2; exit 2; fi
  cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.."
  [[ -f deploy/server/.env ]] || { echo "Missing deploy/server/.env - run setup.sh first" >&2; exit 1; }
  apply_key
  copy_certificate

  git fetch --quiet origin main
  git merge-base --is-ancestor "$sha" origin/main || { echo "Refusing to deploy $sha: it is not on origin/main" >&2; exit 1; }
  previous=$(git rev-parse HEAD)
  echo "Deploying ${sha:0:12} (was ${previous:0:12})"
  git checkout --quiet --detach "$sha"
  if up_and_healthy; then echo "Deployed ${sha:0:12}"; return 0; fi

  echo "New version is not healthy; rolling back to ${previous:0:12}" >&2
  docker compose -f deploy/server/docker-compose.yml logs --tail=80 api >&2 || true
  git checkout --quiet --detach "$previous"
  up_and_healthy || echo "Rollback is not healthy either - check the server" >&2
  exit 1
}

# Without a key on GitHub the server keeps the one it has.
apply_key() {
  [[ -t 0 ]] && return 0 # run by hand in a terminal
  local line file=deploy/server/summary.env rest
  while IFS= read -r -t 5 line || [[ -n $line ]]; do
    [[ $line == ANTHROPIC_API_KEY=?* ]] || continue
    if [[ ${#line} -lt 45 || ${#line} -gt 320 || ! $line =~ ^ANTHROPIC_API_KEY=sk-ant-[A-Za-z0-9_-]+$ ]]; then
      echo "Ignoring ANTHROPIC_API_KEY: it doesn't look like a Claude API key" >&2
      continue
    fi
    rest=$(grep -v '^ANTHROPIC_API_KEY=' "$file" 2>/dev/null || true)
    (umask 077; printf '%s\n' ${rest:+"$rest"} "$line" >"$file.new")
    mv "$file.new" "$file"
    echo "Stored ANTHROPIC_API_KEY"
  done
}

# Teams streams meeting sound over an encrypted connection that the api answers itself, so it needs the certificate that
# the web server already has. NOTES_TLS_FROM in .env is the path without .crt/.key. Only this one certificate is copied.
copy_certificate() {
  local from
  mkdir -p deploy/server/tls
  from=$(sed -n 's/^NOTES_TLS_FROM=//p' deploy/server/.env | tail -1)
  [[ -n $from ]] || return 0
  if [[ ! -r $from.crt || ! -r $from.key ]]; then echo "No certificate at $from.crt" >&2; return 0; fi
  install -o 1000 -g 1000 -m 400 "$from.crt" deploy/server/tls/cert.pem
  install -o 1000 -g 1000 -m 400 "$from.key" deploy/server/tls/key.pem
}

up_and_healthy() {
  timeout -k 10 900 docker compose -f deploy/server/docker-compose.yml up -d --build || return 1
  # nginx looks up the api's address only when it starts.
  docker compose -f deploy/server/docker-compose.yml restart web || return 1
  local port
  port=$(sed -n 's/^NOTES_WEB_PORT=//p' deploy/server/.env | tail -1)
  for _ in $(seq 1 30); do
    if curl --fail --silent --max-time 3 --output /dev/null "http://127.0.0.1:${port:-8090}/api/health"; then return 0; fi
    sleep 2
  done
  return 1
}

main "$@"
