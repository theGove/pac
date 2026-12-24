#!/bin/sh
# Run on the steward host to build and deploy a split test deployment:
#   OPERATOR_SSH=user@operator-host SCORER_SSH=user@scorer-host [UNIVERSITY_SSH=user@university-host] sh deploy/split/steward.sh
# 1. Builds the image and sends it, the compose files and the registry's trust anchors to both hosts.
# 2. On each host, the parties make or keep their own keys and sign their own registry entries
#    (party.sh): the operator on the operator host; the scorer, the sample vendor and the sample
#    publisher on the scorer host. Keys never leave their host.
# 3. Collects the signed entries, the operator's scoring packages and the publisher's bundle; the
#    steward countersigns the entries and publishes the registry log (steward-build.sh).
# 4. Sends the registry to both hosts, the bundle to the operator and the packages to the scorer, and
#    restarts the services. Prints the client release hash for the university to pin
#    (deploy/split/university.sh <hash> on the university host).
# With UNIVERSITY_SSH, it also has the university host make its own scorer's key and entry
# (university.sh entries), sends it the packages licensed to it (university.sh install) and pins the new
# client there (university.sh pin). That host's SSH key may be limited to university.sh.
# Both SSH users need passwordless sudo; the hosts keep their files in $SPLIT_DIR (default /opt/pac),
# with the host names in its .env (split.env.example). The steward's .env, next to this script, has the same.
set -eu
: "${OPERATOR_SSH:?set OPERATOR_SSH}" "${SCORER_SSH:?set SCORER_SSH}"
cd "$(dirname "$0")"
D=${SPLIT_DIR:-/opt/pac}
# The shell reads this file as it runs, so after pulling a new version, start again with it.
[ -n "${PAC_PULLED:-}" ] || { git -C ../.. pull -q; PAC_PULLED=1 exec sh "$(basename "$0")" "$@"; }
SOURCE_COMMIT="$(git -C ../.. rev-parse HEAD)"
set -a; . ./.env; set +a
docker build -q -f ../container/Dockerfile -t pacport ../.. >/dev/null

# send <host> <tar arguments>: unpacks those paths under $D. --numeric-owner: the containers run as
# uid 1000, and a host user with the steward user's name but another uid would otherwise take the files.
send() { h=$1; shift; tar -cz "$@" | ssh "$h" "cd $D && sudo tar -xzpf - --numeric-owner"; }
# party <host> <roles>: runs the parties' job on that host.
party() {
  ssh "$1" "sudo docker run --rm --user root -e ROLES='$2' -e SOURCE_COMMIT=$SOURCE_COMMIT \
    -e OPERATOR_URL=https://$OPERATOR_HOST -e CLIENT_URL=https://$CLIENT_HOST -e VENDOR_URL=https://$VENDOR_HOST \
    -e SCORER_URL=https://$SCORER_HOST -e REGISTRY_ORIGIN=${REGISTRY_ORIGIN:-pacport-test-registry} \
    -e UNIVERSITY_SCORER_ID=${UNIVERSITY_SCORER_ID:-} \
    -v $D/keys:/keys -v $D/party:/party -v $D/registry:/registry:ro pacport sh /app/deploy/split/party.sh"
}

for h in "$OPERATOR_SSH" "$SCORER_SSH"; do
  ssh "$h" "sudo mkdir -p $D/keys $D/party $D/registry $D/data && sudo chmod 700 $D/keys && sudo chown 1000:1000 $D/data"
  docker save pacport | gzip -1 | ssh "$h" "gunzip | sudo docker load" >/dev/null
done
# The operator builds its client with the steward key and the witnesses; the services check the log with them.
[ ! -f out/registry/steward-public.txt ] || for h in "$OPERATOR_SSH" "$SCORER_SSH"; do
  send "$h" -C out registry/steward-public.txt registry/witnesses.txt
done
send "$OPERATOR_SSH" operator.compose.yaml operator.Caddyfile
send "$SCORER_SSH" scorer.compose.yaml scorer.Caddyfile

party "$OPERATOR_SSH" operator
party "$SCORER_SSH" "vendor scorer publisher"
rm -rf in && mkdir -p in/operator in/scorer
ssh "$OPERATOR_SSH" "sudo tar -cz -C $D/party entries scoring" | tar -xz -C in/operator
ssh "$SCORER_SSH" "sudo tar -cz -C $D/party entries bundles" | tar -xz -C in/scorer
if [ -n "${UNIVERSITY_SSH:-}" ]; then
  mkdir -p in/university
  ssh "$UNIVERSITY_SSH" entries | tar -xz -C in/university
fi
# The deploy stops here if the steward's job fails (for example a log that would not extend the old one).
docker compose -f steward.compose.yaml run --rm steward > in/steward.log 2>&1 || { cat in/steward.log >&2; exit 1; }
tail -1 in/steward.log

ssh "$OPERATOR_SSH" "sudo rm -rf $D/registry $D/bundles"
send "$OPERATOR_SSH" -C out registry -C ../in/scorer bundles
ssh "$OPERATOR_SSH" "sudo rm -rf $D/client && sudo mv $D/party/client $D/client"
ssh "$SCORER_SSH" "sudo rm -rf $D/registry $D/scoring"
send "$SCORER_SSH" -C out registry -C ../in/operator scoring
# Caddy is recreated each time: its bind mounts would otherwise keep the replaced folders and files.
ssh "$OPERATOR_SSH" "cd $D && sudo docker compose -f operator.compose.yaml up -d --force-recreate operator && sudo docker compose -f operator.compose.yaml up -d --quiet-pull --force-recreate caddy"
ssh "$SCORER_SSH" "cd $D && sudo docker compose -f scorer.compose.yaml up -d --force-recreate vendor scorer && sudo docker compose -f scorer.compose.yaml up -d --quiet-pull --force-recreate caddy"
echo "deployed to $OPERATOR_SSH and $SCORER_SSH"
PIN=$(ssh "$OPERATOR_SSH" "sha256sum $D/client/.well-known/pac/client-release.json" | cut -d' ' -f1)
echo "client release sha256: $PIN"
if [ -n "${UNIVERSITY_SSH:-}" ]; then
  # The operator's checks, which list the university's scorer, are licensed to the university.
  tar -cz -C in/operator scoring -C ../../out registry/steward-public.txt registry/witnesses.txt | ssh "$UNIVERSITY_SSH" install
  ssh "$UNIVERSITY_SSH" pin "$PIN"
fi
