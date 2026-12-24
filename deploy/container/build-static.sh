#!/bin/sh
# Builds the sample book bundle (signed with a publisher key kept in /out/keys), the dev operator's
# comprehension checks as scoring packages (signed with its checks vendor key, in /out/scoring), a
# steward-signed registry list (operator, sample vendor, publisher, and with SCORER_URL the scorer, the
# checks vendor and its packages), and the course-mode client (its release manifest signed with the dev
# operator's key). Run via: docker compose run --rm build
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
# Start from the published list: the log only grows, so earlier entries stay, in their order.
if [ -f /out/registry/registry.json ]; then cp /out/registry/registry.json $L; else rm -f $L; fi
TODAY=$(date -u +%Y-%m-%d)
# A registered entry can't be changed. When a party moves to a new address, it gets a new key registered
# there, and the old key is revoked from tomorrow: revocation dates are whole days, and the old key may
# have signed results earlier today (what it signed before stays valid). rotate <key-file>
# <type> <fields as JSON> <why>: does that if the key's entry has other values for those fields.
rotate() {
  OLD_KID=$(node -e "
    const fs = require('fs'), crypto = require('crypto');
    const [list, kf, type, want] = process.argv.slice(1);
    if (!fs.existsSync(list) || !fs.existsSync(kf)) process.exit(0);
    const pub = Buffer.from(JSON.parse(fs.readFileSync(kf, 'utf8')).public, 'base64url');
    const kid = crypto.createHash('sha256').update(pub).digest('hex');
    const e = JSON.parse(fs.readFileSync(list, 'utf8')).list.entries.map((s) => s.entry).find((e) => e.type === type && e.key_id === kid);
    const w = JSON.parse(want);
    if (e && Object.keys(w).some((k) => e[k] !== w[k])) console.log(kid);" "$L" "$1" "$2" "$3")
  [ -n "$OLD_KID" ] || return 0
  mv "$1" "${1%.json}-retired-$(echo $OLD_KID | cut -c1-16).json"
  node $R keygen "$1" >/dev/null
  echo $TODAY > "${1%.json}-valid-from.txt"
  node $R revoke $OLD_KID --from $(date -u -d tomorrow +%Y-%m-%d) --reason "superseded: $4" --steward-key /out/keys/steward.json --list $L
}
# The date a key's entry starts: the day it was rotated in, or the given default.
from() { cat "${1%.json}-valid-from.txt" 2>/dev/null || echo $2; }
# The operator's key is kept in its data folder (the single-host operator reads it there) and copied to
# /out/keys/operator.json for a split deployment's operator host.
OPK=/operator-data/operator-key.json
[ -f $OPK ] || { node $R keygen $OPK >/dev/null; chown 1000:1000 $OPK; }
rotate $OPK operator "{\"feed_endpoint\":\"$OPERATOR_URL\",\"course_mode_origin\":\"$CLIENT_URL\"}" "operator moved to $OPERATOR_URL"
chown 1000:1000 $OPK
cp $OPK /out/keys/operator.json && chown 1000:1000 /out/keys/operator.json && chmod 600 /out/keys/operator.json
rotate /out/keys/vendor.json vendor_key "{\"origin\":\"$VENDOR_URL\"}" "vendor moved to $VENDOR_URL"
VENDOR_FROM=$(from /out/keys/vendor.json 2026-12-01)
node $R entry operator --key-file $OPK --valid-from $(from $OPK 2026-12-01) \
  --field operator_id=dev-operator --field "name=PacPort development operator" --field "course_mode_origin=$CLIENT_URL" \
  --field "feed_endpoint=$OPERATOR_URL" --field "client_manifest_url=$CLIENT_URL/.well-known/pac/client-release.json" > /tmp/op.json
node $R entry vendor_key --key-file /out/keys/vendor.json --valid-from $VENDOR_FROM \
  --field vendor_id=pacport-sample-vendor --field "name=PacPort sample vendor" --field "origin=$VENDOR_URL" > /tmp/vendor.json
node $R entry publisher_key --key-file /out/keys/publisher.json --valid-from 2026-12-01 \
  --field publisher_id=pacport-sample --field "name=PacPort sample publisher" > /tmp/pub.json
ENTRIES="op vendor pub"
if [ -n "${SCORER_URL:-}" ]; then
  # P8: the operator writes its checks under its own vendor ID (marked with operator_id), and only a
  # separate scorer runs them. Package IDs are hashes of their manifests, so a rebuild from the same
  # sources gives the same IDs and adds nothing to the log.
  [ -f /out/keys/scorer.json ] || node $R keygen /out/keys/scorer.json >/dev/null
  [ -f /out/keys/checks.json ] || node $R keygen /out/keys/checks.json >/dev/null
  rotate /out/keys/scorer.json scorer "{\"origin\":\"$SCORER_URL\"}" "scorer moved to $SCORER_URL"
  # A package's entry ID has no key in it, so after this key changes, examples/scoring needs new versions.
  rotate /out/keys/checks.json vendor_key "{\"origin\":\"$OPERATOR_URL\"}" "operator moved to $OPERATOR_URL"
  CHECKS_FROM=$(from /out/keys/checks.json 2026-12-23)
  node $R entry scorer --key-file /out/keys/scorer.json --valid-from $(from /out/keys/scorer.json 2026-12-23) \
    --field scorer_id=pacport-test-scorer --field "name=PacPort test scorer" --field "origin=$SCORER_URL" --field kind=central > /tmp/scorer.json
  node $R entry vendor_key --key-file /out/keys/checks.json --valid-from $CHECKS_FROM \
    --field vendor_id=pacport-dev-checks --field "name=PacPort development operator (checks)" --field "origin=$OPERATOR_URL" --field operator_id=dev-operator > /tmp/checks.json
  ENTRIES="$ENTRIES scorer checks"
  rm -rf /out/scoring && mkdir -p /out/scoring
  S=packages/scorer/bin/pacport-scorer.js
  for src in examples/scoring/*.json; do
    name=$(basename "$src" .json)
    id=$(node $S pack "$src" --key-file /out/keys/checks.json --out /out/scoring/$name | node -p "JSON.parse(require('fs').readFileSync(0,'utf8')).package")
    node $R entry scoring_package --key-file /out/keys/checks.json --valid-from $CHECKS_FROM \
      --field vendor_id=pacport-dev-checks --field "assessment_id=$name" --field "package=$id" \
      --json-field 'scorers=["pacport-test-scorer"]' --json-field 'services=[]' > /tmp/pkg-$name.json
    ENTRIES="$ENTRIES pkg-$name"
  done
fi
for e in $ENTRIES; do node $R countersign /tmp/$e.json --steward-key /out/keys/steward.json --list $L >/dev/null; done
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
# The vendor and scorer run as uid 1000 (node), like the operator: only they read their keys.
for k in vendor scorer; do [ -f /out/keys/$k.json ] && chown 1000:1000 /out/keys/$k.json && chmod 600 /out/keys/$k.json; done
# No publisher keys are built in: the client takes them from the registry log, through the operator's mirror.
STEWARD_KEY="$STEWARD_KEY" REGISTRY_ORIGIN="$REGISTRY_ORIGIN" WITNESSES="$WITNESSES" \
OPERATOR_KEY_FILE=$OPK OUT_DIR=/out/client SOURCE_DATE_EPOCH=0 \
  node packages/client/scripts/build.js
chmod -R a+rX /out/client /out/bundles /out/registry
[ -d /out/scoring ] && chmod -R a+rX /out/scoring || true
