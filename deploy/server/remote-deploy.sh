#!/usr/bin/env bash
# Updates this server to a given commit and rolls back if the new version isn't healthy. Same method as Ocak.
#   remote-deploy.sh <40-character commit SHA>
# As a forced command in authorized_keys the SHA arrives in $SSH_ORIGINAL_COMMAND, and the key can run nothing else.
set -euo pipefail

# main() is read completely before it runs, so the script can update its own file.
main() {
  local sha=${1:-${SSH_ORIGINAL_COMMAND:-}} previous
  if [[ ! $sha =~ ^[0-9a-f]{40}$ ]]; then echo "Usage: remote-deploy.sh <40-character commit SHA>" >&2; exit 2; fi
  cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.."
  [[ -f deploy/server/.env ]] || { echo "Missing deploy/server/.env - run setup.sh first" >&2; exit 1; }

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

up_and_healthy() {
  docker compose -f deploy/server/docker-compose.yml up -d --build || return 1
  local port
  port=$(sed -n 's/^NOTES_WEB_PORT=//p' deploy/server/.env | tail -1)
  for _ in $(seq 1 30); do
    if curl --fail --silent --max-time 3 --output /dev/null "http://127.0.0.1:${port:-8090}/api/health"; then return 0; fi
    sleep 2
  done
  return 1
}

main "$@"
