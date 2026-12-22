# PacPort implementation notes

What exists, how it maps to the PAC Specification, and the choices made where the specification is silent. The
specification governs: where this code and [spec/spec.md](https://github.com/theGove/pac/blob/main/spec/spec.md) differ, that is a bug in one of them.

## Status

| Piece | State |
| --- | --- |
| `@pacport/core` | Codes, HKDF derivation, code words, libsodium-compatible sealed boxes (noble), signed records, RFC 8785 canonical JSON, bundle manifest checks |
| Test vectors v1 | Draft: normalization, derivation, canonical JSON, records, vendor results (valid, revoked, tampered), code words with a blocklist retry. All reproduced by `spec/crosscheck/check_vectors.py` with PyNaCl |
| Word lists v1 | Draft: three disjoint lists of 1,024 words; the blocklist is empty so far |
| `@pacport/connector` | LTI 1.3 launch and Deep Linking, codes encrypted at rest (AES-GCM), code rotation, feed sync by prefix, AGS grade posting, egress allowlist, client pinning, admin pages with an audit log, `pacport-csv`. Node container adapter only |
| `@pacport/client` | First-visit flow, code words, display name on device only, shared-device mode with idle timeout, course switcher, "Not you?", hash-checked chapters in a sandboxed frame, comprehension checks, progress rebuilt from the feed, release manifest |
| `@pacport/publisher` | `build`, `keygen` (dev only), `sign`, `verify`, `diff`; accessibility checks before signing |
| `dev-operator` | Profiles, events, checks scored in memory, prefix feed, signed snapshots, catalog, bundle mirror. For development only |

Tested end to end against a real Canvas (LTI 1.3 Deep Linking from Modules, student launch, course mode in a
headless browser, feed sync, grade in the gradebook) with the scripts in [deploy/canvas-e2e](https://github.com/theGove/pac/tree/main/deploy/canvas-e2e).

## Choices where the specification is silent

Each of these needs a decision in the specification before v1; until then this is what PacPort does.

1. **Launch fragment.** Besides `c` (code) and `t` (seat token), the fragment carries `e` (edition) and `ch`
   (chapter): `/book/<book-id>#c=…&e=1.0&ch=3`. Edition and chapter are not secret, but keeping them in the fragment
   keeps them out of operator logs.
2. **Who signs check results.** The specification has the operator seal check results to `enc_pub` but says nothing
   about the signature every feed record carries. The operator signs the ciphertext with its authorization key, and
   the record adds `signer_key_id`. The connector verifies it against the operator's registry entry.
3. **Signed check submissions.** The client signs canonical JSON `{ check_id, lookup_id, answers }` with the profile
   signing key; the submission is `POST /checks/{check_id}/submit { lookup_id, answers, signature }`.
4. **Signed profile deletion.** `DELETE /profiles/{lookup_id}` with `{ signature }` over canonical
   `{ action: "delete_profile", lookup_id }`.
5. **Prefix paging.** `GET /feed/prefix/{p}?since=YYYY-MM-DD&cursor=…`; the next cursor is in a `pac-next` response
   header. Bodies are JSON Lines with `Content-Encoding: gzip`.
6. **Snapshot index.** The response is `{ index, key_id, signature }`, where `index` is
   `{ format: "pac-snapshot/1", operator_id, date, parts: [{ url, records, sha256 }] }`.
7. **Progress on a new device.** The client downloads its own 3-character prefix bucket and decrypts its records
   locally, so the operator never sees a request for one lookup ID.
8. **Record fields.** `check_result` carries `check_id`, `book`, `chapter`, `score`, `max_score`, `item_results`,
   `date`. `assessment_result` carries `max_score` too. The JSON Schemas are still to be written.
9. **Operator entries before the registry log.** Until the steward's log exists, each operator publishes
   `operator.json` (`operator_id`, `course_mode_origin`, `feed_endpoint`, `catalog_url`, `client_manifest_url`,
   `auth_key`). `catalog_url` is not yet in the specification's operator entry.
10. **Grades for readings.** A graded chapter placement scores the best comprehension-check result as a percentage, or
    100 once the chapter is marked complete if it has no check. Only that score reaches the LMS.
11. **Chapter rendering.** Chapter HTML goes into a sandboxed frame (no scripts, no same-origin). Stylesheets are
    inlined, CSS `url()` references dropped, images replaced by data URLs of hash-checked files, and links removed.
12. **Checks of the course-mode client.** The connector re-fetches the client release manifest every 15 minutes, and
    at once when a cached hash disagrees with the pin, and refuses to send students to a client that does not match.

## Not done yet

- Cloudflare Workers adapter for the connector (D1, Cron Triggers, Queues). The code is one fetch-style handler,
  but the database calls are synchronous `node:sqlite` and need an async layer first.
- Edition prompt on course copy, retention schedule and purge, Postgres for large deployments.
- JSON Schemas, the blocklist, and freezing word lists v1.
- Milestone 3 onward: vendor SDK and option A, registry log, publisher key registry, conformance suite, reproducible
  build checks in CI, phase 2 blind tokens, OHTTP, the student hub extension.
- `tsc --checkJs` type checking in CI.
