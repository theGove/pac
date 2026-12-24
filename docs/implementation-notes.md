# PacPort implementation notes

What exists, how it maps to the PAC Specification, and the choices made where the specification is silent. The
specification governs: where this code and [spec/spec.md](https://github.com/theGove/pac/blob/main/spec/spec.md) differ, that is a bug in one of them.

## Status

| Piece | State |
| --- | --- |
| `@pacport/core` | Codes, HKDF derivation, code words, libsodium-compatible sealed boxes (noble), signed records, RFC 8785 canonical JSON, bundle manifest checks |
| Test vectors v1 | Draft: normalization, derivation, canonical JSON, records, vendor results (valid, revoked, tampered), code words with a blocklist retry and a wildcard entry. All reproduced by `spec/crosscheck/check_vectors.py` with PyNaCl |
| Word lists v1 | Draft: three disjoint lists of 1,024 words, reviewed once (one word per stem, no close look-alikes, no appearance, security, meat or race-readable words, basic colors added); a blocklist with `*` wildcards for size words with large animals and slang pairs |
| `@pacport/connector` | LTI 1.3 launch and Deep Linking (readings and vendor assessments), codes encrypted at rest (AES-GCM), code rotation, feed sync by prefix, operator entries and vendor and scorer results checked against the registry (a scorer's result counts only for a package registered with that scorer allowed; a vendor run by an operator counts only through a scorer), scored checks opened with the per-check keys of the chapters placed in the course, results from the university's own scorer (`POST /pac/v1/scorer-results`, the scorer named in the launch fragment as `s`), the re-run check (Node: packages in `RERUN_PACKAGES_DIR`; a result whose re-run differs is kept, held out of grades and shown to instructors), AGS grade posting, egress allowlist, client pinning, admin pages with an audit log, `pacport-csv`. Adapters for a Node container (SQLite, or Postgres with `DATABASE_URL`) and Cloudflare Workers (D1, Cron Trigger); CI runs the connector tests on SQLite, a D1-shaped database, PGlite and a real Postgres; the Workers adapter is tested with `wrangler dev`, not yet deployed |
| `@pacport/client` | Publisher and vendor keys from the registry log (through the operator's mirror, checked against the steward key built into the release, last checkpoint kept on the device). First-visit flow, code words, display name on device only, shared-device mode with idle timeout, course switcher, "Not you?", hash-checked chapters in a sandboxed frame, comprehension checks and vendor assessments in a sandboxed frame (option A; checks from a scorer show their score at once; the university's own scorer, named in the launch fragment, framed when the package's registry entry allows it), progress and scores rebuilt from the feed, release manifest |
| `@pacport/registry` | Registry entries (vendor key, operator, publisher key, scorer, scoring package, revocation; a vendor key may name the operator that runs it) with subject and steward signatures; key validity by date; the registry as a C2SP `tlog-tiles` log with a signed-note checkpoint and witness cosignatures (checked against the RFC 6962 reference roots and the C2SP signed-note example), and as a signed list; `pacport-registry` CLI |
| `@pacport/vendor-sdk` | Verifies operator authorizations against the registry (kid, aud, expiry, replay), seals and signs results, returns them to the issuing operator |
| `@pacport/scorer` | Phases A and B of the scorer role. Scoring packages (`pac-scoring-package/1`: canonical manifest signed by the vendor, items, `data.bin`, `module.wasm`; the package ID is the manifest's SHA-256), checked on load. The shared runner (`pac-score/1`: no imports, a declared memory maximum, a fresh instance per scoring, a worker thread stopped at the time limit). A stock fixed-answer module written in AssemblyScript, built reproducibly (CI rebuilds it and compares). The scorer service: option A frame, item and answer endpoints, the score shown in the frame, the result sealed with the package ID and the answers, signed with the scorer key and returned to the operator, or, for a university-hosted scorer, to its university's connector (`CONNECTOR_URL`); usage counts per package and month. `pacport-scorer pack` and `check` |
| JSON Schemas v1 | Draft, in `spec/schemas/v1`: record plaintexts, feed records, authorization claims, result returns, registry entries and list, snapshot index, client release and bundle manifests |
| `@pacport/conformance` | Draft suite v1: schema validation, 30 black-box checks of an operator API (`pacport-conformance operator <url>`, including that it takes no check answers) and 21 of an option A vendor, driven through a cooperating operator (`pacport-conformance vendor <operator-url>`: frame-ancestors, CORS for the opaque origin, no cookies, forged, altered and replayed authorizations, no answer key in items, the returned result sealed, signed by a registered key and anonymous), 25 of a scorer the same way (`pacport-conformance scorer <operator-url>`: also the package named in the authorization, the scorer and package in the registry, the score back to the frame, and the package ID and answers in the result), and 16 of an operator's client release (`pacport-conformance client <operator-url>`: signed canonical manifest naming its source commit, served files matching it, CSP limiting scripts to the origin, connections to the operator API and frames to registered vendors and scorers, no referrer, nothing from other hosts). and 17 outside checks of a university connector (`pacport-conformance connector <url>`: public tool key only, anonymous Canvas configuration, unregistered platforms and forged or unsigned launches refused, staff and admin guards, security headers, no cross-origin reads). Run in CI against the dev operator, sample vendor, scorer, a fresh client build and a fresh connector, and passing against the test deployment |
| `dev-vendor` | A sample vendor: the option A frame page, item and answer endpoints, scoring in memory. For development only |
| `@pacport/publisher` | `build`, `keygen` (dev only), `sign`, `verify`, `diff`; accessibility checks before signing |
| `dev-operator` | Profiles, events, authorizations and return handles for assessments and comprehension checks (naming the package when a scorer runs it; nothing the operator wrote is offered without one), no scoring, `POST /results`, prefix feed, signed snapshots, catalog, registry mirror, bundle mirror. For development only |

Tested end to end against a real Canvas (LTI 1.3 Deep Linking from Modules, student launch, course mode in a
headless browser, a vendor quiz in its sandboxed frame, feed sync, grades in the gradebook) with the scripts in [deploy/canvas-e2e](https://github.com/theGove/pac/tree/main/deploy/canvas-e2e).

## Choices written into the specification

These are the places where the draft specification was silent and PacPort had to choose. All of them were written
into the specification on December 23, 2026, together with four decisions: unlimited attempts with the best score
counting (10, 17, 21), `https` links in chapters (11), retention set by the university and profile expiry of at most
400 days (25, 26), and the witness quorum (27). The list stays as a record of where each rule came from.

1. **Launch fragment.** Besides `c` (code) and `t` (seat token), the fragment carries `e` (edition) and `ch`
   (chapter): `/book/<book-id>#c=…&e=1.0&ch=3`. Edition and chapter are not secret, but keeping them in the fragment
   keeps them out of operator logs.
2. **Who signs check results.** Superseded on December 23, 2026 by scorers: checks are scoring packages, and the
   scorer signs. Before that, the operator signed check results with its authorization key and the record carried
   `signer_key_id`; connectors and the client still read such records.
3. **Signed check submissions.** Superseded the same day: the operator has no check endpoint, and checks use the
   assessment flow.
4. **Signed profile deletion.** `DELETE /profiles/{lookup_id}` with `{ signature }` over canonical
   `{ action: "delete_profile", lookup_id }`.
5. **Prefix paging.** `GET /feed/prefix/{p}?since=YYYY-MM-DD&cursor=…`; the next cursor is in a `pac-next` response
   header. Bodies are JSON Lines with `Content-Encoding: gzip`.
6. **Snapshot index.** The response is `{ index, key_id, signature }`, where `index` is
   `{ format: "pac-snapshot/1", operator_id, date, parts: [{ url, records, sha256 }] }`.
7. **Progress on a new device.** The client downloads its own 3-character prefix bucket and decrypts its records
   locally, so the operator never sees a request for one lookup ID.
8. **Record fields.** `check_result` carries `check_id`, `book`, `chapter`, `score`, `max_score`, `item_results`,
   `date`. `assessment_result` carries `max_score` too. `section_complete` carries `book`, `chapter` and `section`
   (a string such as `"3.2"`). The draft JSON Schemas in `spec/schemas/v1` pin these down.
9. **Operator entries.** Each operator also publishes `operator.json` (`operator_id`, `course_mode_origin`,
   `feed_endpoint`, `catalog_url`, `client_manifest_url`, `auth_key`). A connector with the steward's registry takes
   the course-mode origin, feed endpoint and key from the registry's operator entry (and the catalog and manifest
   URLs when the entry has them), and refuses an operator the registry does not list; `operator.json` fills in the
   rest. `catalog_url` is not yet in the specification's operator entry.
10. **Grades for readings.** A graded chapter placement scores the best comprehension-check result as a percentage, or
    100 once the chapter is marked complete if it has no check. Only that score reaches the LMS. Attempts are
    unlimited in v1, and the connector tells instructors that the best score counts.
11. **Chapter rendering.** Chapter HTML goes into a sandboxed frame (no scripts, no same-origin). Stylesheets are
    inlined, CSS `url()` references dropped, images replaced by data URLs of hash-checked files. `https` links open in a new tab with no referrer and show
    their host (the frame allows popups that escape the sandbox, nothing else); other links become plain text.
12. **Checks of the course-mode client.** The connector re-fetches the client release manifest every 15 minutes, and
    at once when a cached hash disagrees with the pin, and refuses to send students to a client that does not match.
13. **Asking for an authorization.** The client sends `POST /authorizations { lookup_id, vendor_id, assessment_id,
    assess_pub, signature }`, signed with the profile key over canonical `{ action: "authorize", lookup_id, vendor_id,
    assessment_id, assess_pub }`. The reply is `{ authorization, frame_url, exp }`. Authorizations last the full 4
    hours. The JWS header is `{ alg: "EdDSA", kid, typ: "pac-authz+jwt" }`.
14. **Where the vendor frame lives.** The registry gives only the vendor's `origin`; PacPort frames
    `<origin>/pac/v1/frame`. The specification should name the path or add a `frame_url` field.
15. **postMessage into an opaque origin.** The specification says to post the authorization to the vendor's
    registered origin, but a frame sandboxed without `allow-same-origin` has an opaque origin, so no named target
    can match it. PacPort waits for `{ type: "pac-frame-ready" }` from the frame it created (checked by
    `event.source`), then posts `{ type: "pac-authorization", authorization }` with target `*`. The frame accepts it
    only from a course-mode origin listed in the registry, sends `pac-frame-ready` only to those origins, and its CSP
    `frame-ancestors` lists the same origins. The specification needs to say this.
16. **Option A uses the item API shapes.** The sample vendor's frame calls `POST /pac/v1/items` and
    `POST /pac/v1/answers` on its own origin, the shapes defined for option C, with `Origin: null`.
17. **When an authorization counts as seen.** Fetching items does not use it up; submitting answers does. If the
    result cannot be returned to the operator, the vendor releases it so the student can retry.
18. **Assessment result fields.** The sealed plaintext is `{ v: 1, type: "assessment_result", vendor_id,
    assessment_id, score, max_score, item_results, date }`; the specification lists only `assessment_id`, `score`,
    `item_results` and `date`.
19. **Finding the per-assessment key.** A feed record names the vendor but not the assessment. The connector tries
    each assessment of that vendor placed in the student's course; only the right key opens it.
20. **Reading the registry log.** Leaves are the canonical JSON of `{ entry, subject_sig, steward_sig }`. The
    checkpoint's key name is the log's origin line. The registry is small, so verifiers download every entry bundle,
    recompute the root, and check that it extends the last checkpoint they accepted, instead of fetching proofs. Witness
    cosignatures are choice 27. The steward can also sign the same entries as one list,
    `{ list: { format: "pac-registry-list/1", issued, entries }, key_id, signature }`; verifiers refuse a list older
    than the last one they accepted. The operator mirrors the log at `GET /registry/log/…` and the list at
    `GET /registry/vendors`.
    A revocation entry uses `revoked_key_id` (the specification calls it `key_id`, which clashes with the common
    field) and is signed by the steward only. Entries also carry `catalog_url` where needed.
21. **Grades for assessments.** A graded assessment placement scores the best vendor result as a percentage.
22. **Failed feed records are retried.** A record that fails verification holds the prefix's `since` date back, so it
    is fetched again on the next sync (and logged again).
23. **Paying vendors.** The operator keeps only monthly counts of authorizations per vendor.
24. **Edition prompt.** The first time an instructor opens a reading placement in a course (a new course, or one
    copied from an earlier term), and the operator's catalog has a newer edition of that book, the connector lists
    every reading of that book in the course that would change and asks once: move or keep. Editions compare
    numerically (`1.10` is newer than `1.9`). A chapter missing from the new edition stays on its old edition.
25. **Retention in the connector** (the university chooses the values). `"retention": { results_days, rotated_codes_days, audit_days }` in the
    configuration; after each sync the connector deletes decrypted results, codes retired by rotation (with their
    results), and audit entries older than that. Nothing is deleted unless configured.
26. **Profile expiry.** At most 400 days after last activity (the specification's cap). The dev operator uses 180 by
    default (`PROFILE_EXPIRY_DAYS`, refused above 400) and publishes it as `profile_expiry_days` in `operator.json`;
    the operator conformance checks require it.
27. **Witnesses.** Cosignatures follow C2SP tlog-cosignature (`cosignature/v1`: key ID from SHA-256(name, newline,
    0x04, key); signature over `cosignature/v1\ntime <t>\n` and the checkpoint body; the line holds key ID,
    8-byte time and signature). They have not yet been checked against another implementation's vectors. A
    verifier (connector `registry.witnesses` and `witness_quorum`; client `WITNESSES` and `WITNESS_QUORUM` at
    build time; sample vendor `REGISTRY_WITNESSES`) refuses a checkpoint without the quorum: 2 when three or more
    witnesses are listed, 1 when one or two are. `pacport-registry witness` is a witness that reads the whole log and checks it extends
    the checkpoint it last cosigned, instead of serving the C2SP witness API with consistency proofs. The test
    deployment runs one, under the steward's control, so it shows the format but not independence.
28. **Changing a registered key's details.** A logged entry can't be changed, so a vendor that moves to a new
    origin registers a new key there and the steward revokes the old key from that day; results the old key
    signed before then stay valid. The connector caches the registry for an hour, and fetches it again (once a
    sync) when a record names a key it doesn't know, so a new key works at once. The test deployment's build
    does this when `VENDOR_URL` changes.

## Scorers: phase A choices

- **Module interface.** `score(input, input_len, data, data_len) -> i64` with the answer key passed as separate
  bytes, so a module need not decode base64. The result is UTF-8 JSON at a pointer and length packed into the i64.
- **Memory and time.** The runner reads the module's own declared memory maximum (it must have one, within
  `limits.memory_mib`) instead of watching growth, and runs each scoring in a fresh worker thread, stopped 3
  seconds after `limits.time_ms`; a scoring that took longer than the limit is rejected.
- **Answers kept.** The scorer keeps only answers to the package's items, in the shapes their kinds allow, and
  puts them in the sealed result (always, per the decision of December 23, 2026).
- **Checks.** The dev operator's checks use vendor ID `pacport-dev-checks` (registered with `operator_id`), and its
  catalog lists `check_id` and `check_vendor_id` per chapter only when a scorer is registered for the check. The
  connector fetches the catalog once a sync to know which check IDs to try.
- **Choosing a scorer.** The operator uses the newest valid package entry and the first scorer it allows that is
  not university-hosted. The authorization names the package, never the scorer.
- **Withdrawing a package.** A revocation whose `revoked_key_id` is the package ID.
- **Billing.** The scorer counts usage per package and month (`GET /pac/v1/usage` with a bearer token). Item
  statistics (over at least 20 results) are not built.
- **Key changes and packages.** A package entry's ID (`scoring_package:<vendor>:<package>`) names the package but
  not the key that signs it, and the entry is valid only while that key is. So when a vendor's key changes, its
  packages need new versions to be registered again: the test deployment's checks went to version 2 when the
  operator moved, and to 3 when each party began making its own key. Whether the ID should include the key is
  an open question for the specification.
- **Revocation dates are whole days.** A key revoked from a date is refused for everything dated that day, so a
  key revoked on the day it was replaced would lose what it signed earlier that day. The test steward revokes a
  superseded key from the day after its replacement starts. (The first five keys replaced this way, on
  2026-12-24, were revoked from that day, before this was noticed.) A key revoked because it leaked should still
  be revoked at once; whether the specification should allow a time as well as a date is an open question.
- **A record is checked once.** The connector checks a feed record's signature when it first stores it and
  doesn't check it again when the feed is read again: a key revoked later would otherwise reject results it had
  already accepted.
- **Hosting.** The scorer runs as a Node container. A Workers scorer would deploy each package as its own Worker,
  because Workers cannot compile WebAssembly sent at run time; not built.

## Scorers: phase B choices

- **Results from the university's scorer are numbered below zero.** They are not feed records, so they take
  sequence numbers counting down from -1 for the student's lookup ID; feed records keep theirs. A table of the
  signatures already stored makes a repeated post harmless.
- **Finding the student.** The connector tries the per-assessment keys of every active enrollment in a course
  where the assessment, or any book, is placed, and keeps the first that opens the result and matches a
  placement. That costs one key derivation per enrollment tried, which is fine at a university's scale.
- **What is compared in a re-run.** The score, the maximum, and each item's ID and `correct` flag, in order.
- **A re-run that fails to run** (a package that will not load, or a module error) is logged and the result is
  kept unmarked: a broken re-run is not evidence against the scorer.
- **The steward job starts from the log.** It rebuilds its working list from the logged entries
  (`pacport-registry list-from-log`), adds the new ones, writes the log, and only then publishes the list, so a
  refused log (a logged entry changed) leaves both as they were and stops the deploy. Before this, a refused log
  once left a published list that disagreed with the log.
- **A package that gains a scorer gets a new version.** Its registry ID does not change with its scorer list, and
  a logged entry cannot change, so the test checks went to version 5 to list the university scorer. Whether the
  spec should make this the rule or give scorer listings their own entries is open.
- **The client falls back** to the operator's frame when the course names no scorer, the registry cannot be read,
  or the package's entry does not list the named scorer. It keeps the named scorer with the course on that device
  and takes it from each launch, so a university that stops running one is followed at the next launch.

## Not done yet

- Scorers, phases C and D: enclave scorers; outside services (host functions with recorded responses) and the
  `long` item kind. Item statistics for vendors. Re-runs on the Workers connector (Workers cannot compile
  WebAssembly sent at run time, so it would need the packages deployed with it).
- A deployed Workers connector, and Queues for large feeds (the Cron Trigger runs one sync at a time).
- A final read of the word lists (22 less familiar words remain in `nouns1`), and freezing word lists v1 and the schemas.
- Inside checks for connectors (egress, retention, code storage) need an operator's cooperation or an audit; the suite checks only what is reachable from outside.
- Independent witnesses, the C2SP witness API (add-checkpoint with consistency proofs), and proofs for verifiers that do not read the whole log.
- Option C (item API over OHTTP), independent verification of reproducible builds (CI checks only that two builds match), phase 2 blind tokens, the
  student hub extension.
