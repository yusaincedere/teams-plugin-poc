#!/usr/bin/env bash
# One-time setup on the server: writes .env with fresh passwords. An existing .env is kept.
#   ./setup.sh notes.example.com <tenant id> <client id>
set -euo pipefail
cd "$(dirname "$0")"
if [[ -f .env ]]; then echo ".env already exists - keeping it."; exit 0; fi
guid='^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
if [[ ! ${1:-} =~ ^[a-z0-9.-]+$ || ! ${2:-} =~ $guid || ! ${3:-} =~ $guid ]]; then
  echo "Usage: setup.sh <host name> <tenant id> <client id>" >&2
  exit 2
fi
umask 077
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
REDIS_PASSWORD=$(openssl rand -hex 24)
METRICS_TOKEN=$(openssl rand -hex 24)
ENTRA_TENANT_ID=$2
ENTRA_CLIENT_ID=$3
ENTRA_APP_URI=api://$1/$3
NOTES_ADMINS=
EOF
echo "Wrote .env"
