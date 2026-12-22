#!/bin/sh
# Builds the sample book bundle (signed with a publisher key kept in /out/keys) and the course-mode
# client (its release manifest signed with the dev operator's key). Run via: docker compose run --rm build
set -eu
cd /app
mkdir -p /out/keys /out/bundles
P=packages/publisher/bin/pacport-publish.js
[ -f /out/keys/publisher.json ] || node $P keygen /out/keys/publisher.json
rm -rf /out/bundles/pond-life
node $P build examples/books/pond-life /out/bundles/pond-life/1.0 --publisher pacport-sample --book pond-life --edition 1.0 --published 2026-12-22
node $P sign /out/bundles/pond-life/1.0 --key-file /out/keys/publisher.json
PUBLISHER_KEYS=$(node -p "JSON.parse(require('fs').readFileSync('/out/keys/publisher.json','utf8')).public") \
OPERATOR_KEY_FILE=/operator-data/operator-key.json OUT_DIR=/out/client SOURCE_DATE_EPOCH=0 \
  node packages/client/scripts/build.js
chmod -R a+rX /out/client /out/bundles
