#!/bin/sh
# Builds the sample book bundle (signed with a publisher key kept in /out/keys), a steward-signed
# registry list (operator, sample vendor and publisher), and the course-mode client (its release
# manifest signed with the dev operator's key). Run via: docker compose run --rm build
# Test keys only: a real steward key never sits next to the services it certifies.
set -eu
cd /app
mkdir -p /out/keys /out/bundles
P=packages/publisher/bin/pacport-publish.js
[ -f /out/keys/publisher.json ] || node $P keygen /out/keys/publisher.json
rm -rf /out/bundles/pond-life
node $P build examples/books/pond-life /out/bundles/pond-life/1.0 --publisher pacport-sample --book pond-life --edition 1.0 --published 2026-12-22
node $P sign /out/bundles/pond-life/1.0 --key-file /out/keys/publisher.json
R=packages/registry/bin/pacport-registry.js
mkdir -p /out/registry
[ -f /out/keys/steward.json ] || node $R keygen /out/keys/steward.json >/dev/null
[ -f /out/keys/vendor.json ] || node $R keygen /out/keys/vendor.json >/dev/null
STEWARD_KEY=$(node -p "JSON.parse(require('fs').readFileSync('/out/keys/steward.json','utf8')).public")
L=/out/registry/registry.json.new
rm -f $L
node $R entry operator --key-file /operator-data/operator-key.json --valid-from 2026-12-01 \
  --field operator_id=dev-operator --field "name=PacPort development operator" --field "course_mode_origin=$CLIENT_URL" \
  --field "feed_endpoint=$OPERATOR_URL" --field "client_manifest_url=$CLIENT_URL/.well-known/pac/client-release.json" > /tmp/op.json
node $R entry vendor_key --key-file /out/keys/vendor.json --valid-from 2026-12-01 \
  --field vendor_id=pacport-sample-vendor --field "name=PacPort sample vendor" --field "origin=$VENDOR_URL" > /tmp/vendor.json
node $R entry publisher_key --key-file /out/keys/publisher.json --valid-from 2026-12-01 \
  --field publisher_id=pacport-sample --field "name=PacPort sample publisher" > /tmp/pub.json
for e in op vendor pub; do node $R countersign /tmp/$e.json --steward-key /out/keys/steward.json --list $L >/dev/null; done
node $R verify $L --steward-public "$STEWARD_KEY"
mv $L /out/registry/registry.json
# The same entries as a tlog-tiles log; this refuses to write a log that does not extend the old one.
node $R log /out/registry/registry.json --steward-key /out/keys/steward.json --origin "$REGISTRY_ORIGIN" --out /out/registry/log
echo "$STEWARD_KEY" > /out/registry/steward-public.txt
# A test witness cosigns the checkpoint after checking the log extends the one it cosigned last. A real
# witness is run by someone other than the steward; this one only exercises the format and the checks.
[ -f /out/keys/witness.json ] || node $R keygen /out/keys/witness.json >/dev/null
WITNESS_NAME=witness.pacport-test
node $R witness /out/registry/log --steward-public="$STEWARD_KEY" --origin "$REGISTRY_ORIGIN" \
  --witness-key /out/keys/witness.json --witness-name $WITNESS_NAME --state /out/keys/witness-state.json
WITNESSES="$WITNESS_NAME=$(node -p "JSON.parse(require('fs').readFileSync('/out/keys/witness.json','utf8')).public")"
echo "$WITNESSES" > /out/registry/witnesses.txt
node $R verify-log /out/registry/log --steward-public="$STEWARD_KEY" --origin "$REGISTRY_ORIGIN" --witness="$WITNESSES"
chmod a+r /out/keys/vendor.json
# No publisher keys are built in: the client takes them from the registry log, through the operator's mirror.
STEWARD_KEY="$STEWARD_KEY" REGISTRY_ORIGIN="$REGISTRY_ORIGIN" WITNESSES="$WITNESSES" \
OPERATOR_KEY_FILE=/operator-data/operator-key.json OUT_DIR=/out/client SOURCE_DATE_EPOCH=0 \
  node packages/client/scripts/build.js
chmod -R a+rX /out/client /out/bundles /out/registry
