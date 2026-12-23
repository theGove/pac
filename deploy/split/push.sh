#!/bin/sh
# Copies the image and the built files from the build host to the two hosts of a split deployment
# and restarts their services. Run it on the build host after deploy/container/redeploy-client.sh.
#   OPERATOR_SSH=user@operator-host SCORER_SSH=user@scorer-host sh deploy/split/push.sh
# Both users need passwordless sudo; the hosts keep their files in $SPLIT_DIR (default /opt/pac).
# Caddy is recreated each time: its bind mounts would otherwise keep the replaced folders and files.
set -eu
: "${OPERATOR_SSH:?set OPERATOR_SSH}" "${SCORER_SSH:?set SCORER_SSH}"
D=${SPLIT_DIR:-/opt/pac}
OUT="$(cd "$(dirname "$0")/../container" && pwd)/out"
CLIENT=${CLIENT_DIR:-/srv/pac/client}
SPLIT="$(cd "$(dirname "$0")" && pwd)"

send() { # host, then tar arguments: replaces those paths under $D
  # --numeric-owner: the containers run as uid 1000, and a host user with the build user's name
  # but another uid would otherwise take the files (and the key files are mode 600).
  h=$1; shift
  sudo tar -cz "$@" | ssh "$h" "cd $D && sudo tar -xzpf - --numeric-owner"
}
for h in "$OPERATOR_SSH" "$SCORER_SSH"; do
  ssh "$h" "sudo mkdir -p $D/out/keys && sudo mkdir -p $D/data && sudo chown 1000:1000 $D/data"
  docker save pacport | gzip -1 | ssh "$h" "gunzip | sudo docker load" >/dev/null
done
ssh "$OPERATOR_SSH" "sudo rm -rf $D/out/bundles $D/out/registry $D/client"
send "$OPERATOR_SSH" -C "$OUT/.." out/bundles out/registry out/keys/operator.json -C "$(dirname "$CLIENT")" "$(basename "$CLIENT")" -C "$SPLIT" operator.compose.yaml operator.Caddyfile
ssh "$SCORER_SSH" "sudo rm -rf $D/out/registry $D/out/scoring"
send "$SCORER_SSH" -C "$OUT/.." out/registry out/scoring out/keys/vendor.json out/keys/scorer.json -C "$SPLIT" scorer.compose.yaml scorer.Caddyfile
ssh "$OPERATOR_SSH" "cd $D && sudo docker compose -f operator.compose.yaml up -d --force-recreate operator && sudo docker compose -f operator.compose.yaml up -d --quiet-pull --force-recreate caddy"
ssh "$SCORER_SSH" "cd $D && sudo docker compose -f scorer.compose.yaml up -d --force-recreate vendor scorer && sudo docker compose -f scorer.compose.yaml up -d --quiet-pull --force-recreate caddy"
echo "pushed to $OPERATOR_SSH and $SCORER_SSH"
