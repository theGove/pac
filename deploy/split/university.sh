#!/bin/sh
# Run on the university host of a split deployment (the connector, from deploy/container): pulls the
# repository, builds the connector's image from it, pins the client release and restarts the connector.
#   sh deploy/split/university.sh [sha256]
# Give the hash steward.sh printed: the connector then refuses any other client, including one changed
# on the operator host. Without it, the release the client host serves now is pinned.
# The steward host may run it over SSH with a key limited to this script, in authorized_keys:
#   restrict,command="sh ~/pac/deploy/split/university.sh $SSH_ORIGINAL_COMMAND" ssh-ed25519 ...
set -eu
bad() { echo "not a sha256: $1" >&2; exit 1; }
[ $# -le 1 ] || bad "$*"
case "${1:-}" in *[!0-9a-f]*) bad "$1";; esac
[ -z "${1:-}" ] || [ ${#1} -eq 64 ] || bad "$1"
cd "$(dirname "$0")/../container"
git -C ../.. pull -q
docker build -q -f Dockerfile -t pacport ../.. >/dev/null 2>&1
CLIENT_URL=$(sed -n 's/^CLIENT_URL=//p' .env)
SERVED=$(curl -fsS "$CLIENT_URL/.well-known/pac/client-release.json" | sha256sum | cut -d' ' -f1)
PIN=${1:-$SERVED}
[ "$PIN" = "$SERVED" ] || echo "warning: $CLIENT_URL serves $SERVED, not $PIN; students will be refused until it matches" >&2
python3 - "$PIN" <<'PY'
import json, sys
c = json.load(open("connector.json"))
for op in c["operators"]:
    op["pinned_client_sha256"] = sys.argv[1]
json.dump(c, open("connector.json", "w"), indent=2)
PY
docker compose up -d --force-recreate connector >/dev/null 2>&1
echo "client pinned: $PIN"
