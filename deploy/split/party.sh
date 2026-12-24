#!/bin/sh
# Runs on each outside host of a split deployment, in the pacport image (steward.sh starts it over SSH).
# Each party makes and keeps its own key in /keys, which never leaves its host, and writes its signed
# registry entries to /party/entries for the steward to countersign. Only public keys and signed
# entries go to the steward.
#   ROLES: any of operator, vendor, scorer, publisher, university-scorer
#   OPERATOR_URL, CLIENT_URL, VENDOR_URL, SCORER_URL, REGISTRY_ORIGIN, SOURCE_COMMIT;
#   UNIVERSITY_SCORER_ID and UNIVERSITY_SCORER_URL for a university's own scorer (the operator then licenses its
#   checks to it too)
# The operator also packs its comprehension checks (for the scorer) and builds and signs its course-mode
# client into /party/client, with the steward key and witnesses from /registry. The publisher builds and
# signs the sample bundle into /party/bundles.
set -eu
cd /app
R=packages/registry/bin/pacport-registry.js
TODAY=$(date -u +%Y-%m-%d)
mkdir -p /keys /party
chmod 700 /keys
rm -rf /party/entries /party/scoring /party/client /party/bundles
mkdir -p /party/entries

# key <name> <what it is registered for>: makes the key on first use. A registered entry can't be
# changed, so when the party moves (the second argument changes) it makes a new key; the steward revokes
# the old one when the new one's entry arrives.
key() {
  f=/keys/$1.json
  if [ -f "$f" ] && [ "$(cat /keys/$1.for 2>/dev/null)" != "$2" ]; then
    kid=$(node -e "const k = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
      console.log(require('crypto').createHash('sha256').update(Buffer.from(k.public, 'base64url')).digest('hex').slice(0, 16))" "$f")
    mv "$f" "/keys/$1-retired-$kid.json"
  fi
  if [ ! -f "$f" ]; then
    node $R keygen "$f" >/dev/null
    echo "$TODAY" > /keys/$1.valid-from
    echo "made a new $1 key" >&2
  fi
  printf '%s' "$2" > /keys/$1.for
  # The services run as uid 1000 (node) and read only their own key.
  chown 1000:1000 "$f"; chmod 600 "$f"
}
# entry <file name> <type> <key name> <fields...>: the party's own signed entry.
entry() {
  out=$1 type=$2 k=$3; shift 3
  node $R entry "$type" --key-file /keys/$k.json --valid-from "$(cat /keys/$k.valid-from)" "$@" > /party/entries/$out.json
}

for role in $ROLES; do case $role in
operator)
  key operator "$OPERATOR_URL $CLIENT_URL"
  entry operator operator operator --field operator_id=dev-operator --field "name=PacPort development operator" \
    --field "course_mode_origin=$CLIENT_URL" --field "feed_endpoint=$OPERATOR_URL" \
    --field "client_manifest_url=$CLIENT_URL/.well-known/pac/client-release.json"
  # P8: the operator writes its checks under a vendor ID of its own (marked with operator_id), and only a
  # separate scorer runs them. A package's entry ID has no key in it, so after this key changes,
  # examples/scoring needs new versions.
  key checks "$OPERATOR_URL"
  entry checks vendor_key checks --field vendor_id=pacport-dev-checks --field "name=PacPort development operator (checks)" \
    --field "origin=$OPERATOR_URL" --field operator_id=dev-operator
  mkdir -p /party/scoring
  S=packages/scorer/bin/pacport-scorer.js
  # Listing a university's scorer licenses the package to that university (spec: University-hosted scorers).
  SCORERS="[\"pacport-test-scorer\"${UNIVERSITY_SCORER_ID:+,\"$UNIVERSITY_SCORER_ID\"}]"
  for src in examples/scoring/*.json; do
    name=$(basename "$src" .json)
    id=$(node $S pack "$src" --key-file /keys/checks.json --out /party/scoring/$name | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).package")
    entry pkg-$name scoring_package checks --field vendor_id=pacport-dev-checks --field "assessment_id=$name" --field "package=$id" \
      --json-field "scorers=$SCORERS" --json-field 'services=[]'
  done
  # The client takes publisher keys from the registry log, through the operator's mirror.
  STEWARD_KEY=$(cat /registry/steward-public.txt) WITNESSES=$(cat /registry/witnesses.txt) \
  OPERATOR_API="$OPERATOR_URL" OPERATOR_KEY_FILE=/keys/operator.json OUT_DIR=/party/client SOURCE_DATE_EPOCH=0 \
    node packages/client/scripts/build.js
  ;;
vendor)
  key vendor "$VENDOR_URL"
  entry vendor vendor_key vendor --field vendor_id=pacport-sample-vendor --field "name=PacPort sample vendor" --field "origin=$VENDOR_URL"
  ;;
scorer)
  key scorer "$SCORER_URL"
  entry scorer scorer scorer --field scorer_id=pacport-test-scorer --field "name=PacPort test scorer" --field "origin=$SCORER_URL" --field kind=central
  ;;
publisher)
  key publisher pacport-sample
  entry publisher publisher_key publisher --field publisher_id=pacport-sample --field "name=PacPort sample publisher"
  P=packages/publisher/bin/pacport-publish.js
  node $P build examples/books/pond-life /party/bundles/pond-life/1.0 --publisher pacport-sample --book pond-life --edition 1.0 --published 2026-12-22 >/dev/null
  node $P sign /party/bundles/pond-life/1.0 --key-file /keys/publisher.json >/dev/null
  ;;
university-scorer)
  key university-scorer "$UNIVERSITY_SCORER_URL"
  entry university-scorer scorer university-scorer --field "scorer_id=$UNIVERSITY_SCORER_ID" --field "name=PacPort test university scorer" \
    --field "origin=$UNIVERSITY_SCORER_URL" --field kind=university
  ;;
*) echo "unknown role $role" >&2; exit 1;;
esac; done
chmod -R a+rX /party
echo "entries: $(ls /party/entries | tr '\n' ' ')"
