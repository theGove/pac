#!/bin/sh
# Rebuilds the image, the client and the sample bundle, publishes the client, and re-pins it in connector.json.
set -eu
cd "$(dirname "$0")"
git -C ../.. pull -q
export SOURCE_COMMIT="$(git -C ../.. rev-parse HEAD)"
docker build -q -f Dockerfile -t pacport ../.. >/dev/null 2>&1
# On the build host of a split deployment (deploy/split) set SERVICES=connector: the operator runs elsewhere.
docker compose up -d ${SERVICES:-operator connector} >/dev/null 2>&1
docker compose run --rm build | tail -1
sudo rm -rf /srv/pac/client.new && sudo cp -r out/client /srv/pac/client.new && sudo chmod -R a+rX /srv/pac/client.new
sudo rm -rf /srv/pac/client && sudo mv /srv/pac/client.new /srv/pac/client
PIN=$(sha256sum /srv/pac/client/.well-known/pac/client-release.json | cut -d" " -f1)
python3 - "$PIN" <<'PY'
import json, sys
c = json.load(open("connector.json"))
for op in c["operators"]:
    op["pinned_client_sha256"] = sys.argv[1]
json.dump(c, open("connector.json", "w"), indent=2)
PY
docker compose up -d --force-recreate connector >/dev/null 2>&1
echo "client pinned: $PIN"
