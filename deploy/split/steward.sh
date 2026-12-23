#!/bin/sh
# Run on the steward host: pulls the repository, builds the image, runs the build job and pushes the
# results to the operator and scorer hosts. Prints the client release hash for the university to pin
# (deploy/split/university.sh <hash> on the university host).
#   OPERATOR_SSH=user@operator-host SCORER_SSH=user@scorer-host sh deploy/split/steward.sh
set -eu
cd "$(dirname "$0")"
git -C ../.. pull -q
export SOURCE_COMMIT="$(git -C ../.. rev-parse HEAD)"
docker build -q -f ../container/Dockerfile -t pacport ../.. >/dev/null
docker compose -f steward.compose.yaml run --rm build | tail -1
sh push.sh
echo "client release sha256: $(sha256sum out/client/.well-known/pac/client-release.json | cut -d' ' -f1)"
