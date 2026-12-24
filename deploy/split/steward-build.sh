#!/bin/sh
# The steward's part of a split deployment, run in the pacport image on the steward host (steward.sh
# starts it). Countersigns the entries the parties sent (/in/<host>/entries), revokes a party's old key
# when it registered a new one, and publishes the list and its tlog-tiles log in /out/registry, cosigned by
# the test witness. The steward and witness keys are in /out/keys; no other party's key is here.
set -eu
cd /app
R=packages/registry/bin/pacport-registry.js
K=/out/keys
mkdir -p $K /out/registry
[ -f $K/steward.json ] || node $R keygen $K/steward.json >/dev/null
STEWARD_KEY=$(node -p "JSON.parse(require('fs').readFileSync('$K/steward.json', 'utf8')).public")
L=/out/registry/registry.json.new
# Start from the logged entries, in their order: the log only grows, so they all stay. (Starting from the log
# rather than the published list also mends a list that a failed run left out of step with the log.)
REGISTRY_ORIGIN=${REGISTRY_ORIGIN:-pacport-test-registry}
rm -f $L
if [ -f /out/registry/log/checkpoint ]; then
  node $R list-from-log /out/registry/log --steward-key $K/steward.json --origin "$REGISTRY_ORIGIN" --list $L
elif [ -f /out/registry/registry.json ]; then cp /out/registry/registry.json $L; fi
for e in /in/*/entries/*.json; do node $R countersign "$e" --steward-key $K/steward.json --list $L | grep -v '^unchanged' || true; done
# This test steward treats a party's new key as replacing its old one: the old key is revoked from the
# day after the new one starts. Revocation dates are whole days, and the old key may have signed
# results earlier on the day it was replaced; what it signed before then stays valid.
node -e "
  const { entries } = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).list;
  const list = entries.map((s) => s.entry);
  const revoked = new Set(list.filter((e) => e.type === 'revocation').map((e) => e.revoked_key_id));
  const party = (e) => (e.type === 'operator' ? e.operator_id : e.scorer_id ?? e.vendor_id ?? e.publisher_id);
  const keyed = list.filter((e) => ['operator', 'vendor_key', 'scorer', 'publisher_key'].includes(e.type));
  for (const e of keyed) {
    if (revoked.has(e.key_id)) continue;
    const newer = keyed.filter((n) => n.type === e.type && party(n) === party(e) && n.key_id !== e.key_id && !revoked.has(n.key_id) && n.valid_from >= e.valid_from);
    const next = newer.sort((a, b) => (a.valid_from < b.valid_from ? 1 : -1))[0];
    if (!next || list.indexOf(next) < list.indexOf(e)) continue;
    const from = new Date(next.valid_from + 'T00:00:00Z');
    from.setUTCDate(from.getUTCDate() + 1);
    console.log(e.key_id + ' ' + from.toISOString().slice(0, 10) + ' ' + e.type + ':' + party(e));
    revoked.add(e.key_id);
  }" $L | while read -r kid from what; do
  node $R revoke "$kid" --from "$from" --reason "superseded: $what registered a new key" --steward-key $K/steward.json --list $L
done
node $R verify $L --steward-public "$STEWARD_KEY"
# The same entries as a tlog-tiles log. This refuses, before writing anything, a log that does not extend the
# old one (a logged entry changed or removed), and then the list is not published either.
node $R log $L --steward-key $K/steward.json --origin "$REGISTRY_ORIGIN" --out /out/registry/log
mv $L /out/registry/registry.json
echo "$STEWARD_KEY" > /out/registry/steward-public.txt
# A test witness cosigns the checkpoint after checking the log extends the one it cosigned last. A real
# witness is run by someone other than the steward; this one only exercises the format and the checks.
[ -f $K/witness.json ] || node $R keygen $K/witness.json >/dev/null
WITNESS_NAME=witness.pacport-test
node $R witness /out/registry/log --steward-public="$STEWARD_KEY" --origin "$REGISTRY_ORIGIN" \
  --witness-key $K/witness.json --witness-name $WITNESS_NAME --state $K/witness-state.json
WITNESSES="$WITNESS_NAME=$(node -p "JSON.parse(require('fs').readFileSync('$K/witness.json', 'utf8')).public")"
echo "$WITNESSES" > /out/registry/witnesses.txt
node $R verify-log /out/registry/log --steward-public="$STEWARD_KEY" --origin "$REGISTRY_ORIGIN" --witness="$WITNESSES"
chmod -R a+rX /out/registry
