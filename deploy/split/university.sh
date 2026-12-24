#!/bin/sh
# Run on the university host of a split deployment: the connector, from deploy/container, and the
# university's own scorer if it runs one (spec: University-hosted scorers).
#   sh deploy/split/university.sh pin [sha256]
#       pulls the repository, builds the image, pins the client release and restarts the connector (and
#       the university scorer). Give the hash steward.sh printed: the connector then refuses any other
#       client, including one changed on the operator host. Without it, the release served now is pinned.
#   sh deploy/split/university.sh entries
#       makes the university scorer's key the first time (kept in deploy/container/university/keys) and
#       writes its signed registry entry, as a tar on stdout, for the steward to countersign.
#   sh deploy/split/university.sh install
#       reads a tar on stdin: scoring/ (the packages vendors licensed to the university, for its scorer and
#       the connector's re-run check) and registry/ (the steward key and witnesses).
# A bare sha256 means pin. The steward host may run these over SSH with a key limited to this script, in
# authorized_keys:
#   restrict,command="sh ~/pac/deploy/split/university.sh $SSH_ORIGINAL_COMMAND" ssh-ed25519 ...
# Settings in deploy/container/.env: CLIENT_URL, and for a university scorer UNIVERSITY_SCORER_ID and
# UNIVERSITY_SCORER_URL.
set -eu
usage() { echo "usage: university.sh pin [sha256] | entries | install" >&2; exit 1; }
hex64() { [ ${#1} -eq 64 ] && [ -z "$(printf %s "$1" | tr -d 0-9a-f)" ]; }
cmd=${1:-pin}
if hex64 "$cmd"; then set -- pin "$cmd"; cmd=pin; fi
cd "$(dirname "$0")/../container"
U=university
setting() { sed -n "s/^$1=//p" .env; }
# The shell reads this file as it runs, so after pulling a new version, start again with it.
[ -n "${PAC_PULLED:-}" ] || { git -C ../.. pull -q; PAC_PULLED=1 exec sh ../split/university.sh "$@"; }
image() { docker build -q -f Dockerfile -t pacport ../.. >/dev/null 2>&1; }

case "$cmd" in
pin)
  [ $# -le 2 ] || usage
  [ -z "${2:-}" ] || hex64 "$2" || usage
  image
  CLIENT_URL=$(setting CLIENT_URL)
  SERVED=$(curl -fsS "$CLIENT_URL/.well-known/pac/client-release.json" | sha256sum | cut -d' ' -f1)
  PIN=${2:-$SERVED}
  [ "$PIN" = "$SERVED" ] || echo "warning: $CLIENT_URL serves $SERVED, not $PIN; students will be refused until it matches" >&2
  python3 - "$PIN" <<'PY'
import json, sys
c = json.load(open("connector.json"))
for op in c["operators"]:
    op["pinned_client_sha256"] = sys.argv[1]
json.dump(c, open("connector.json", "w"), indent=2)
PY
  docker compose up -d --force-recreate connector >/dev/null 2>&1
  if [ -f $U/party/entries/university-scorer.json ]; then
    docker compose --profile university-scorer up -d --force-recreate university-scorer >/dev/null 2>&1
  fi
  echo "client pinned: $PIN"
  ;;
entries)
  [ $# -eq 1 ] || usage
  image
  mkdir -p $U/keys $U/party
  docker run --rm --user root -e ROLES=university-scorer \
    -e UNIVERSITY_SCORER_ID="$(setting UNIVERSITY_SCORER_ID)" -e UNIVERSITY_SCORER_URL="$(setting UNIVERSITY_SCORER_URL)" \
    -v "$PWD/$U/keys:/keys" -v "$PWD/$U/party:/party" pacport sh /app/deploy/split/party.sh >&2
  tar -cz -C $U/party entries
  ;;
install)
  [ $# -eq 1 ] || usage
  rm -rf $U/incoming && mkdir -p $U/incoming
  tar -xz -C $U/incoming --no-same-owner
  for d in scoring registry; do
    [ -d $U/incoming/$d ] || continue
    rm -rf $U/$d && mv $U/incoming/$d $U/$d && chmod -R a+rX $U/$d
  done
  rm -rf $U/incoming
  echo "installed: $(ls $U/scoring 2>/dev/null | tr '\n' ' ')"
  ;;
*) usage ;;
esac
