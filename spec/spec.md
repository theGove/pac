# PAC Specification

Draft of 2026-11-30.

PAC (Protocol for Accountless Coursework) lets universities assign textbooks, reading analytics and third-party assessments while no party outside the university can tell which person did the work. Only the university can connect a student to their reading record and scores.

## Status and scope

- **Status.** Draft. Availabooks is the protocol steward.
- **Scope.** This specification binds every PAC operator, university connector, assessment vendor, scorer and content publisher. An individual operator's prices, contracts and corporate governance are out of scope.
- **Operators.** PrivaCourse is the first certified operator. Its implementation and business terms are its own and outside this specification.
- **Neutral labels.** Derivation labels use the `pac/` prefix and never name an operator, so codes, derived keys and test vectors work the same with every certified operator.
- **Publication.** This specification, its word lists, test vectors and JSON schemas are published in this repository under CC BY 4.0, so anyone can implement or republish them.
- **Reference implementation.** The open-source core library, connector, client, vendor SDK, publisher tooling, registry and conformance suite are PacPort, the reference implementation. It is one implementation of this specification, not part of it.

## Overview

A university issues each student a secret course code. The student reads, takes comprehension checks and takes vendor assessments in an account-free course mode run by a certified operator. Results flow back to the university as an encrypted public feed that only the university can read.

### Goals

- Students use course materials with no operator account, and no name, email or student ID is ever sent to the operator.
- The university is the only party that can link a course code to a student.
- Content publishers never learn that any reader is enrolled in any course.
- Assessment vendors never learn who a student is, and cannot link one student's assessments to each other.
- No party outside the university sees both which profile did the work and how well it was done, even when an operator writes its own assessments.
- Results are tamper-evident: the university can verify that each score came from the named vendor or scorer, unchanged.
- Universities integrate once, through the university connector. Vendors integrate once, through the shared vendor key registry. Both then work with any certified operator, and a university can switch operators without changing its connector, its content placements or its vendors.

### Non-goals

- Identity-based proctoring. It defeats the design and is not supported.
- Account recovery by the operator. The LMS link is the only way back in.
- Instructor dashboards at the operator. Reporting lives in the LMS.
- Full anonymity. The system is pseudonymous: the university can identify students, and the operator briefly sees network addresses.

### Design principles

1. **Knowledge is split by party.** No single party outside the university holds both identity and activity.
2. **The code is the account.** A secret course code, issued by the university, stands in for login, keys and identity.
3. **Secrets stay in the browser.** The code travels in the URL fragment and is never sent to a server.
4. **Stored data is unreadable to its host.** The operator stores events and results encrypted to keys only code holders can derive.
5. **Trust is made checkable.** Open specifications, open-source client code, published test vectors and independent audits replace promises.

## Roles

The university is the only party that ever holds identity and activity together.

| Role | Responsibilities | Knows | Never knows |
| --- | --- | --- | --- |
| Student | Reads, takes checks and assessments | Their code, code words, progress, scores | Nothing withheld |
| University (with university connector) | Buys seats; through its connector, issues codes, launches course mode, pulls and decrypts the feed, writes grades | Code-to-student mapping; decrypted analytics and results | Nothing withheld |
| Operator | Runs course mode, sells seats, verifies tokens, issues vendor authorizations, relays vendor traffic, publishes the feed; never scores | Anonymous profiles (lookup ID and public keys); event timing; transient network addresses; which institutions bought seats | Student identity; which university a profile belongs to; stored event and result contents; answers and scores, including for its own assessments and comprehension checks |
| Assessment vendor | Delivers and scores its own assessments, or writes scoring packages for a scorer to run | Scoring its own: per-assessment public key, answers, scores; network address only if loaded directly. Using a scorer: usage counts, and item statistics over at least 20 results | Student identity; lookup ID; links between one student's assessments |
| Scorer | Runs vendors' and operators' scoring packages, shows their items, seals and signs the results | Per-assessment public key, answers, scores; network address | Student identity; lookup ID; which university a profile belongs to; links between one student's assessments |
| Content publisher | Publishes books and signed release bundles; licenses content to operators | Its own readers; which operators it licenses | That any reader is enrolled in any course; codes; results |
| Steward | Maintains this specification, certifies operators and connectors, runs the shared registries | Certified operators, connectors and vendors | Codes, profiles and results |

Availabooks is both the steward and the first content publisher. The roles are kept separate in this specification. An operator may also be a vendor, writing assessments and comprehension checks for its own courses, but then a scorer that is not the operator scores them (P8). Every flow outside the university carries only codes, public keys or ciphertext.

Identity stays inside the university, where the LMS hands launches to the connector over LTI 1.3. Every flow that leaves the university carries only a code in a URL fragment, public keys, ciphertext or signed bundles. The steward's registries hold the public keys every party checks.

## Privacy model

The protocol guarantees that identity and course activity are never held together outside the university, provided the parties do not collude and the published client code is the code that runs.

### Properties

- **P1 Unlinkable identity.** Operators, vendors and content publishers receive no name, email, student ID, LMS user ID or course name.
- **P2 Unreadable storage.** Events and results at rest at the operator are encrypted to keys derived from the course code.
- **P3 Non-revealing retrieval.** University queries do not reveal which profiles belong to the university.
- **P4 Cross-assessment unlinkability.** A vendor or scorer cannot tell that two assessments were taken by the same student.
- **P5 Payment unlinkability.** Seat tokens are blind-signed, so the operator cannot tell which purchase a profile came from.
- **P6 Result integrity.** Every result is signed by its vendor or its scorer and verified by the university.
- **P7 Organizational separation.** Content publishers and operators are separate organizations on separate infrastructure with no shared logs.
- **P8 Scoring separation.** No organization scores work for profiles it operates. An operator never scores anything, and work an operator writes (its own assessments and its comprehension checks) is scored only by a scorer. A central scorer is a separate organization from every operator whose students it scores, on separate infrastructure with no shared logs, and is audited like an operator. Vendors that are not operators may score their own assessments.

### Threat model

| Threat | Mitigation |
| --- | --- |
| Public reads the open feed | Ciphertext only, under unguessable lookup IDs |
| Operator reads stored data | Data encrypted to public keys; the operator holds no private keys |
| Operator links traffic to publisher reader accounts | Separate organization, domain and infrastructure; no shared logs or analytics |
| Vendor links assessments to one student | Fresh per-assessment keys; no lookup ID sent to the vendor |
| Operator forges or alters scores | Vendor or scorer signatures verified by the university against the public key registry |
| Operator writes its own assessments and links scores to profiles | Scored only by a separate scorer (P8); the operator never sees answers or scores; connectors reject results for an operator's own vendor IDs that a scorer did not sign |
| Scorer links one student's assessments | Fresh per-assessment keys; no lookup ID sent to the scorer; no network addresses in its logs |
| Scorer alters a score | Scorer signature; the sealed result carries the answers, so the package can be run again on them (Re-run check) |
| Leaked or shared code | The university rotates the code and ignores events under the old lookup ID |
| Shared computer | Session-only storage option; "Not you?" removal |
| Malicious client update exfiltrates the code | Open-source client, reproducible builds, published hashes, client pinning by the connector, strict CSP, audits |
| Collusion between an operator and a vendor | Neither holds identity; contractual no-re-identification terms |
| LMS provider combines its data with an operator's | Connector conformance profile keeps codes out of LMS analytics; contractual terms |

### Residual trust

- The operator sees event timing at the moment events happen, and stores only their ciphertext.
- A scorer sees answers and scores in plaintext at the moment of scoring, and the student's network address, but does not retain them. A scorer used for many assessments sees many students' addresses, so its logs follow the operator logging rules.
- A scorer holds vendors' scoring packages, including answer keys. Scorer terms and audits protect them.
- The operator sees network addresses transiently for rate limiting.
- The university must trust that the deployed client matches the published source. Client integrity measures and client pinning make this checkable.

### FERPA position

- Education records exist at the university once the connector decrypts the feed.
- The operator acts for the institution but holds no personally identifiable information, so it relies on de-identification under 34 CFR 99.31(b)(1).
- Whether coded records held for an institution that holds the key count as education records is unsettled. The risk is low because nothing identifiable sits outside the university.
- Universities obtain a short written no-re-identification commitment from their operator, and operators flow the same terms down to vendors.
- Content publishers and the steward handle no education records.

## Course codes and key derivation

Each student gets one random 130-bit code per course enrollment, and every identifier and key is derived from it in the browser or the university connector.

### Code format

- 26 characters of RFC 4648 base32 (A–Z, 2–7), 130 bits from a cryptographically secure generator.
- Displayed in groups of four with hyphens, e.g. `K7QM-4XRT-9WPL-…`.
- No institution prefix, course marker, checksum or other structure.
- Generated by the university connector or another university-run service. Operators never generate course codes, and codes never reach operator servers.

### Delivery

The university shows the student a link with the code in the URL fragment:

```
https://<operator-origin>/book/<book-id>#c=<code>&t=<seat-token>
```

Browsers do not send the fragment to servers, so the code never reaches the operator's servers, CDN or logs. The book ID identifies content only. The seat token is present only when seats are gated (see Seats and blind tokens).

### Normalization

Before any derivation, the code is uppercased and every character outside A–Z and 2–7 is removed. All implementations must apply exactly this rule.

### Derivation

All values use HKDF-SHA256 (RFC 5869) with the normalized code's 26 ASCII bytes as input keying material, an empty salt, the info label below as ASCII bytes, and an output length of 32 bytes unless stated otherwise.

| Value | HKDF info label | Sent to the operator |
| --- | --- | --- |
| Lookup ID (32 bytes, hex) | `pac/lookup/v1` | Yes |
| Signing keypair (Ed25519 seed) | `pac/sign/v1` | Public key only |
| Encryption keypair (X25519 seed) | `pac/enc/v1` | Public key only |
| Per-assessment keypair (X25519 seed) | `pac/assess/v1/<vendor-id>/<assessment-id>` | Never; the vendor receives its public key |
| Code words | `pac/codewords/v1` | Never |

The raw code and all private keys never leave the browser or the university connector.

### Key construction

Every implementation turns HKDF output into keys exactly this way, so that independent implementations derive identical keys from the same code.

- **Lookup ID.** The 32-byte output, written as 64 lowercase hex characters.
- **Ed25519 signing keys.** The 32-byte output is the RFC 8032 private key seed. In libsodium this is `crypto_sign_seed_keypair`.
- **X25519 encryption keys** (profile and per-assessment). The 32-byte output is used directly as the RFC 7748 private key; the X25519 function applies clamping. The public key is X25519(private key, 9). Implementations must not hash the output first. In libsodium, derive the public key with `crypto_scalarmult_base`, not `crypto_box_seed_keypair`, which hashes the seed with SHA-512 and produces different keys.
- **Code words.** HKDF with an output length of 4 bytes.
- **Sealed records.** The libsodium sealed box (`crypto_box_seal`): an ephemeral X25519 key, XSalsa20-Poly1305, and a nonce of BLAKE2b-192 over the ephemeral public key followed by the recipient public key.
- **Signatures.** Ed25519 (RFC 8032, pure mode) over the raw ciphertext bytes.

## Code words

A three-word phrase such as "Blue Otter Lantern," derived from the code, lets a student confirm that the course-mode client and the university are using the same code.

### Derivation

1. Derive 4 bytes with HKDF-SHA256, info `pac/codewords/v1`; read them as a big-endian 32-bit integer `n`.
2. Word 1 = `adjectives[(n >> 22) & 1023]`; word 2 = `nouns1[(n >> 12) & 1023]`; word 3 = `nouns2[(n >> 2) & 1023]`.
3. If the phrase matches a blocklist entry, repeat with info `pac/codewords/v1/1`, then `/2`, and so on; use the first phrase not blocked. An entry is three tokens, one for each word; a token is a word, or `*`, which matches any word. So `big hippo *` blocks every phrase that starts "Big Hippo".

### Word lists

- Three lists of exactly 1,024 words each, so each word comes from an exact 10-bit slice with no bias.
- Concrete, friendly, easy to picture: colors, animals, everyday objects.
- No word that sounds like another word that could fill the same place in a phrase: another adjective for the first word, another animal, plant or food for the second, another object or place for the third. Homophones of other kinds of word are allowed, because the slot makes them clear: "bear" is fine as an animal although "bare" sounds the same.
- No near-identical spellings of words of the same kind, no hard spellings, and no offensive, sad or medical words.
- A published blocklist of combinations that read badly together. An entry can use `*` for any word, so one entry blocks a bad pair with every third word.

### Versioning and test vectors

- Word lists and the blocklist are published in this specification, versioned, and never edited once published. Changes ship as `v2`.
- The specification publishes test vectors: sample codes with their expected lookup IDs, public keys and phrases.
- Every implementation (university connectors, LMS plugins and every operator's client) must pass the test vectors.

### Rules

- The phrase is a visual check only. With 30 bits, collisions are expected after roughly 30,000 codes, which is acceptable.
- The phrase is never a login, recovery method or lookup key.
- The connector shows the phrase next to the launch link; the client shows it in the header.
- An optional color and icon may be derived from the same output, always shown alongside the words.

## Course-mode client

Each operator serves an open-source course-mode web app that has no login, keeps secrets in browser storage on the operator's own origin, and never sends the code or the student's chosen name to any server.

### Origin and isolation

- Served only from the operator's course-mode origin, a registrable domain separate from any content publisher's, so cookies and storage are isolated by the browser.
- No login, no account features, no links that pass a session to or from a publisher's site.
- No third-party scripts, analytics, tag managers, ad pixels, error reporters or session-replay tools.
- Strict Content Security Policy: `connect-src` limited to the operator's API (and the OHTTP relay, if used); vendor content only in cross-origin iframes.
- `Referrer-Policy: no-referrer` on every page.
- All book content is served from the operator's own mirror of signed publisher release bundles, never loaded from a publisher's site. The client checks every file's hash against the signed manifest before displaying it.

**Top-level only.** Course mode always runs as a top-level page. Connectors open it in a new tab or window, and the client sends `Content-Security-Policy: frame-ancestors 'none'` so no LMS or other site can frame it. Browsers partition storage in embedded frames, so a framed client would also lose its codes and display name between visits.

### First visit

1. Read the code (and seat token, if present) from the fragment, then remove the fragment from the address bar.
2. Normalize the code, derive the lookup ID, keys and code words.
3. Ask whether this is the student's own device. If not, keep everything in session storage only.
4. Show the code words and ask the student to confirm they match the LMS.
5. Ask, optionally, "What should we call you?"
6. Register the profile if the lookup ID is new (see Profiles and event recording).

### Display name rules

- Stored in local storage (or session storage on shared devices) on the operator's course-mode origin only. Never in a cookie.
- Never included in any network request, form, vendor launch, export file name, page title or URL.
- Never supplied by the LMS. The student types it.
- Scoped per device; the student enters it again on a new device, unless they link a personal hub (see Student hubs).

### Returning, devices and courses

- The client keeps a local list of codes entered on that device, with a course switcher showing each profile's code words and the student's label for it.
- The same code on another device derives the same profile. The client shows progress by downloading the profile's whole 3-character prefix bucket from the feed and decrypting its own records locally, so the operator never sees a request for one lookup ID.
- Requests for different codes carry no shared identifier, and no request ever carries two lookup IDs.
- A "Not you? Remove from this device" control clears the name, codes and cached data. An optional idle timeout applies on shared devices.
- Lost code or cleared browser: the student clicks the LMS link again. The operator cannot recover a code.

### Chapter display

- Chapter HTML is shown in a sandboxed frame with no scripts and no same-origin access, built only from files checked against the signed manifest.
- Stylesheets from the bundle are inlined, and CSS `url()` references are dropped. Images are replaced by data URLs of hash-checked files; any image not in the bundle is removed.
- **Links.** `https` links open in a new tab with no referrer (`target="_blank"`, `rel="noopener noreferrer"`) and show the destination's host. Every other link (relative, `mailto:`, `javascript:` and so on) is shown as plain text. The frame allows popups that escape the sandbox, and nothing else, so a click opens an ordinary tab. Links are part of the signed bundle; a click tells the destination only that someone reading the book followed it.

## Profiles and event recording

A profile is a lookup ID plus two public keys; every event is encrypted in the browser and signed before the operator stores it.

### Registration

```
POST /profiles
{ lookup_id, sign_pub, enc_pub, seat_token? }
```

- The operator stores only `lookup_id`, `sign_pub`, `enc_pub` and a creation date.
- If seats are gated, the operator verifies the blind-signed token, checks it is unspent, and marks it spent.
- Registration is rate-limited; storage per profile is capped.

### Events

1. The client builds an event, e.g. `{ type: "chapter_complete", book, chapter: 3, date: "2026-11-21" }`.
2. It encrypts the event to `enc_pub` (libsodium sealed box) and signs the ciphertext with the signing private key.
3. It sends `POST /profiles/{lookup_id}/events { ciphertext, signature }`.
4. The operator verifies the signature against `sign_pub` and appends the ciphertext. It cannot decrypt it.

### Record encoding

- **Canonical JSON.** The plaintext of every event and result is canonical JSON (RFC 8785), encoded as UTF-8, before it is sealed.
- **Types.** Every plaintext has `v` (schema version, an integer) and `type`. Protocol v1 defines `section_complete`, `chapter_complete`, `check_result` and `assessment_result`. The specification repository publishes a JSON Schema for each, and receivers reject unknown types.
- **Fields.** `section_complete`: `book`, `chapter`, `section` (a string such as `"3.2"`), `date`. `chapter_complete`: `book`, `chapter`, `date`. `check_result`: `vendor_id`, `check_id`, `package`, `book`, `chapter`, `score`, `max_score`, `item_results`, `answers`, `date`. `assessment_result`: `vendor_id`, `assessment_id`, `score`, `max_score`, `item_results`, `date`, plus `package` and `answers` when a scorer made it. `answers` is the list the student submitted (`[{ id, value }]`), so a result can be checked by running its package again.
- **Dates.** Day-level ISO 8601 strings (`YYYY-MM-DD`), never times.
- **Transport encoding.** In JSON messages, keys, ciphertexts and signatures are base64url without padding, and lookup IDs are lowercase hex.
- **Example.** `{"book":"intro-bio","chapter":3,"date":"2026-11-21","type":"chapter_complete","v":1}`, with keys sorted as RFC 8785 requires.

### Granularity

- Record section or chapter completion and day-level dates by default.
- Do not record per-page timestamps, scroll depth, dwell time, or time of day.
- Any new event type requires a published specification change.

### Deletion and expiry

- `DELETE /profiles/{lookup_id}` with `{ signature }`, made with the signing key over canonical `{ "action": "delete_profile", "lookup_id": … }`, removes the profile and all its data.
- Profiles expire a published number of days after last activity, `profile_expiry_days` in the operator's `operator.json`, and never more than 400 days after it, so a student can be away for a year without losing their history and no idle profile is kept longer. Expiry removes the profile and its records.

## Comprehension checks

Comprehension checks are scoring packages, written by the operator (or by anyone it chooses) and run by a scorer, so the operator never sees a check's answers or score.

1. The operator registers a vendor ID for its checks (a `vendor_key` entry with its `operator_id`, so connectors know the vendor is the operator) and registers each check as a scoring package (Scoring packages) with `kind: "check"` and the check's `book`, `edition` and `chapter`.
2. The catalog lists the check for its chapter as `check_id` and `check_vendor_id`.
3. The student takes the check through the assessment flow, with the check ID as the assessment ID: the client derives the per-check key pair with info `pac/assess/v1/<check-vendor-id>/<check-id>`, the operator issues an authorization naming the package, and the scorer's frame shows the items in the chapter page.
4. The scorer seals a `check_result` to the per-check public key, signs it, shows the score to the student at once, and returns it to the operator, which stores it as a `check` record.
5. The connector, which knows the check IDs of the chapters placed in each course from the operator's catalog, tries each one's per-check key; only the right one opens the record.

Requirements:

- Item types limited to multiple choice, numeric and short fixed responses, so answers do not invite identifying text.
- No plaintext answers or scores in databases, logs, caches or analytics, at the scorer or anywhere else. Audits confirm this.
- Item-level results are included in the encrypted record so the university can handle inspection requests and grade appeals.

## Assessment vendor integration

Vendors integrate once through the shared registries, receive no identity or lookup ID, and return signed results that the operator stores but cannot read. A vendor either scores its own assessments or gives a scoring package to a scorer, which then plays the vendor's part in the flow below (Scorers).

### Assessment flow

1. The student, in course mode, selects an assessment (e.g. "Quiz 3, Vendor V").
2. The client derives a per-assessment keypair from the code with info `pac/assess/v1/<vendor-id>/<assessment-id>`.
3. The operator issues to the vendor a signed authorization ("paid seat, assessment Q3", with no lookup ID and no seat-token data), a one-time return handle, and the per-assessment public key. The authorization is signed with the operator's key from the operator registry.
4. The student takes the assessment through one of the transports below.
5. The vendor scores it, encrypts `{ v: 1, type: "assessment_result", vendor_id, assessment_id, score, max_score, item_results, date }` to the per-assessment public key, signs the ciphertext with its vendor key, and sends it to the operator with the return handle.
6. The operator maps the return handle to the lookup ID, attaches the ciphertext to the profile, and retires the handle. It cannot read or alter the result without breaking the signature.
7. The university connector retrieves the profile, derives the per-assessment private key, decrypts, and verifies the vendor signature.

### Authorization and return handle

- **Requesting.** The client sends `POST /authorizations { lookup_id, vendor_id, assessment_id, assess_pub, signature }`, the signature made with the profile signing key over canonical `{ action: "authorize", lookup_id, vendor_id, assessment_id, assess_pub }`. The reply is `{ authorization, frame_url, exp }`.
- **Format.** The authorization is a compact JWS signed with EdDSA (Ed25519) by the operator's registered authorization key, with header `{ alg: "EdDSA", kid, typ: "pac-authz+jwt" }`, `kid` naming that key.
- **Claims.** `iss` (operator ID), `aud` (vendor ID), `assessment_id`, `assess_pub` (the per-assessment X25519 public key, base64url), `handle`, `jti`, `iat` and `exp`, and `package` (the package ID, lowercase hex) when a scorer scores the assessment. The lifetime is at most 4 hours. It carries no lookup ID, seat token, course or university data, and it names the package, not the scorer.
- **Return handle.** 16 random bytes, base64url, single use, expiring with the authorization.
- **Returning a result.** The vendor sends `POST /results` to the operator's API with `{ handle, assessment_id, ciphertext, signature, vendor_key_id }`. The signature is Ed25519 over the ciphertext bytes, made with the vendor's registered result-signing key. A scorer sends `scorer_key_id` instead of `vendor_key_id`, and the operator accepts it only if that scorer is registered and the package in the handle's authorization is registered for the assessment with that scorer allowed.
- **Vendor checks.** Vendors reject an authorization whose `kid` is not a current operator key in the registry, whose `aud` is not the vendor, or that has expired or been used before.
- **When an authorization is used.** Fetching items does not use it up; submitting answers does. If the vendor cannot return the result to the operator, it releases the authorization so the student can try again.
- **Attempts.** In protocol v1 a student may ask for a new authorization for the same assessment at any time, so attempts are unlimited and connectors grade the best result (University connector, Grades). Attempt limits are planned for a later version: a limit set at placement, signed by the connector, and enforced by the operator per lookup ID.

### Transport options

| Option | Vendor sees | Operator sees | Status |
| --- | --- | --- | --- |
| A. Vendor iframe from the vendor's own domain | Network address, answers | Neither | Required baseline |
| B. Reverse proxy through the operator | Answers | Network address and answers in transit | Not recommended; vendor scripts must never run on the operator's course-mode origin |
| C. Oblivious HTTP relay (RFC 9458); client renders items from the vendor API | Answers | Network address only | Preferred for vendors that build to the item API |

**Option A framing.** The client loads `<origin>/pac/v1/frame`, where `origin` is the vendor's registered origin. Vendor frames use `sandbox="allow-scripts allow-forms"` and never `allow-same-origin`, so the vendor runs in an opaque origin with no cookies or storage. The browser itself enforces the no-persistent-cookie obligation.

**Passing the authorization.** The authorization never goes in the frame URL. Because the frame's origin is opaque, no named target origin can match it, so:

1. The frame posts `{ type: "pac-frame-ready" }` to its parent, addressed only to course-mode origins listed in the operator registry.
2. The client accepts that message only from the frame it created (checked by `event.source`), then posts `{ type: "pac-authorization", authorization }` to that frame with target `*`.
3. The frame accepts the authorization only from a course-mode origin listed in the registry, and its `frame-ancestors` lists the same origins.

**Item endpoints.** Option A frames use the same two endpoints as the item API (option C), `POST /pac/v1/items` and `POST /pac/v1/answers` on the vendor's own origin, called from the frame with `Origin: null`.

### Item API (option C)

- **Transport.** Two endpoints on the vendor, reached only through the operator's Oblivious HTTP relay (RFC 9458). The vendor's registry entry lists its item API URL and OHTTP key configuration URL.
- **Items.** `POST /pac/v1/items` with `{ authorization }` returns `{ items: [...] }`. Each item has `id`, `kind` (`choice`, `multi_choice`, `numeric` or `short`), `prompt`, and either `choices` (for choice kinds) or `max_length` (for `short`, at most 40 characters).
- **Answers.** `POST /pac/v1/answers` with `{ authorization, answers: [{ id, value }] }` returns `{ status: "received" }`. Scores never come back on this path; they arrive only as a sealed result in the feed.
- **Content.** Prompts and choices are plain text or a published Markdown subset with no links, scripts or remote images. Images are inline data URLs up to a published size limit, so rendering an item never contacts another host.

### Registries

- Each vendor publishes an Ed25519 result-signing key once, in the shared vendor key registry. The steward runs this registry, not any operator.
- The steward publishes the registry as an append-only, publicly auditable log so keys cannot be swapped silently. Operators and universities may run mirrors.
- University connectors pin or monitor the log and reject results signed by unknown or revoked keys.
- The same log holds an operator registry. Each entry lists a certified operator's authorization-signing key, course-mode origin and feed endpoint. Vendors accept authorizations only from operators listed there, so a vendor integrates once and works with every certified operator.
- When certification lapses or is withdrawn, the steward records a revocation in the log.
- **Changing a registered key's details.** A logged entry is never changed. A party that changes a detail (such as a vendor moving to a new origin) registers a new key with the new details, and the steward revokes the old key from that day; results the old key signed before then stay valid. Verifiers that meet a record signed by a key they do not know fetch the registry again before rejecting it.

### Registry log format

- **Log.** The registry is a C2SP `tlog-tiles` log. Leaves are the canonical JSON of `{ entry, subject_sig, steward_sig }`. Checkpoints are C2SP signed notes signed by the steward, whose key name is the log's origin line.
- **Witnesses.** Independent witnesses cosign checkpoints in the C2SP `tlog-cosignature` format (`cosignature/v1`). A witness cosigns a checkpoint only after checking that it extends the last one it cosigned. The steward publishes the list of witnesses. Verifiers require cosignatures from 2 listed witnesses once at least 3 independent witnesses are listed, and from 1 until then; a verifier that cannot get enough keeps using the last checkpoint it accepted. Protocol v1 is not final until at least 2 witnesses independent of the steward are listed.
- **Entries.** Each entry is canonical JSON `{ entry, subject_sig, steward_sig }`. The `entry` has `type`, `id`, `public_key`, `key_id` and `valid_from`, plus fields for its type:
  - `vendor_key`: `vendor_id`, `name`, `origin` (option A frames load `<origin>/pac/v1/frame`), and optionally `item_api_url` and `ohttp_config_url`.
  - `operator`: `operator_id`, `name`, `course_mode_origin`, `feed_endpoint`, `client_manifest_url`, optionally `catalog_url`, and in phase 2 `token_issuer_key`.
  - `publisher_key`: `publisher_id` and `name`.
  - `scorer`: `scorer_id`, `name`, `origin` (scorer frames load `<origin>/pac/v1/frame`) and `kind` (`central`, `enclave` or `university`); `public_key` is its result-signing key. An enclave scorer adds `measurement`, the hash of its attested build.
  - `scoring_package`: `vendor_id`, `assessment_id`, `package` (the package ID), `scorers` (the scorer IDs allowed to run it) and `services` (outside services it uses; empty in protocol v1). Its `public_key` and `key_id` are the vendor's registered key, which makes `subject_sig`; its `id` is `scoring_package:<vendor-id>:<first 16 characters of the package ID>`. It is valid while that vendor key is valid.
  - `vendor_key` entries may add `operator_id`, naming the operator that runs the vendor. Results for such a vendor count only if a scorer signed them (P8).
  - `revocation`: `revoked_key_id`, `revoked_from` and `reason`. To withdraw one scoring package, `revoked_key_id` is its package ID. A revocation is the steward's statement: its `public_key` and `key_id` are the steward's, both signatures are made with the steward's key, and verifiers check only `steward_sig`.
- **Signatures.** `subject_sig` is made with the key being registered, proving its holder controls it. `steward_sig` is made with the steward's registry key. Both are Ed25519 over the canonical bytes of `entry`.
- **Verification.** Verifiers keep the last checkpoint they accepted and accept a newer one only if it extends it: either by a consistency proof, or, since the registry is small, by downloading every entry bundle and recomputing the root. A key is valid for a record when the record's date falls on or after the key's `valid_from` and before any `revoked_from`.
- **Mirrors and the list form.** The operator mirrors the log at `GET /registry/log/…`. The steward may also sign the same entries as one list, `{ list: { format: "pac-registry-list/1", issued, entries }, key_id, signature }`, served at `GET /registry/vendors`; verifiers refuse a list whose `issued` date is older than the last they accepted.

### Vendor obligations

Each operator flows these obligations down to its vendors by contract:

- No accounts, persistent cookies, fingerprinting or cross-session linking.
- No attempt to re-identify students; no sharing of per-session data with content publishers or anyone else.
- Item types that do not invite identifying text; no identity-based proctoring.
- Delete assessment data on a published schedule after results are returned.
- Accessibility conformance (WCAG) for all delivered content.

### Vendor payment

Operators pay vendors from aggregate counts of authorizations issued per period. An operator keeps only monthly counts per vendor, nothing per authorization once it has expired. Vendors never see or verify university seat tokens.

## Scorers

A scorer runs scoring packages for vendors and operators, so the party that wrote an assessment need not be the party that scores it. It is required where the operator wrote the work (P8), and any vendor may use one instead of running its own scoring servers.

### Scoring packages

A scoring package is what a vendor (or an operator, for its comprehension checks) gives a scorer. It holds five files:

- `manifest.json`: canonical JSON `{ format: "pac-scoring-package/1", vendor_id, assessment_id, version, title, kind, abi, items_sha256, data_sha256, module_sha256, services, limits }`. `kind` is `assessment` or `check`; a check adds `book`, `edition` and `chapter`. `abi` is `pac-score/1`. `services` is empty in protocol v1. `limits` is `{ memory_mib, time_ms }`, at most 64 and 2000.
- `manifest.sig`: `{ key_id, signature }`, Ed25519 over the canonical bytes of the manifest, made with a key registered for `vendor_id` and valid on the day it is checked.
- `items.json`: `{ items }`, the items as the item API returns them (same kinds and content rules).
- `data.bin`: the answer key and any other scoring data, in a form the module reads. It is the vendor's secret.
- `module.wasm`: the scoring module, WebAssembly.

The **package ID** is the lowercase hex SHA-256 of the manifest's canonical bytes. Because the manifest holds the hashes of the other files, it names the whole package, in the authorization, in the sealed result and in the registry.

**Module interface (`pac-score/1`).** The module has no imports in protocol v1, so it cannot reach the network, a clock or any other state. It exports `memory`, `alloc(len: i32) -> i32` and `score(input: i32, input_len: i32, data: i32, data_len: i32) -> i64`. The runner instantiates a fresh module for each scoring, writes the canonical JSON `{ answers, items }` and the bytes of `data.bin` into memory obtained from `alloc`, and calls `score`. The result is a pointer in the high 32 bits and a length in the low 32 bits, naming UTF-8 JSON `{ score, max_score, item_results: [{ id, correct }] }`. The runner rejects a result unless `0 <= score <= max_score` and every `item_results` ID is an item ID, and stops a module that goes over its limits. Given the same answers, a package always gives the same result.

**Checks before use.** A scorer accepts a package only if the signature verifies, every file matches its hash, the module has no imports and has the exports above, the items follow the item rules, and the registry has a `scoring_package` entry for that package ID that lists the scorer.

**What the scorer receives.** The compiled module, not its source, and the scoring data, which for most assessments is the real secret: hashed answers would not protect it, because answers with few choices are easy to guess from their hashes. Scorer terms forbid extracting, copying or reusing packages and keep them only while licensed; audits check this. An enclave scorer also keeps them from its own operator.

### Scoring flow

The flow is the assessment flow, with the scorer in the vendor's place:

1. The operator learns from the registry that a scorer scores the assessment (a `scoring_package` entry for its vendor and assessment ID) and puts the package ID in the authorization. The `frame_url` it returns is the frame of a central scorer that the entry allows.
2. The client frames `<scorer origin>/pac/v1/frame` with the option A rules (sandbox, `pac-frame-ready`, the authorization passed by `postMessage`).
3. The scorer accepts the authorization as a vendor does (a current operator key, not expired, not used before), and also requires that `aud` and `assessment_id` match a package it holds whose ID is the `package` claim.
4. It shows the package's items, takes the answers on `POST /pac/v1/answers`, and runs the module.
5. It seals the `assessment_result` (or `check_result`) with `package` and `answers` to `assess_pub`, signs the ciphertext with its registered key, and returns it to the operator with `scorer_key_id`. If returning fails, it releases the authorization so the student can try again.
6. It shows the score to the student in the frame at once. The score goes to the frame only, never through the operator.

### Scorer kinds

- **Central.** One scorer serves the students of many universities, for the vendors that choose it. It must be a separate organization from every operator whose students it scores (P8).
- **Enclave.** A central scorer running inside a hardware-protected enclave, so that the company running the machine cannot read packages, answers or scores. The steward registers the enclave's key with the measurement of the published, reproducible build it attests to.
- **University-hosted.** A university runs a scorer for its own students, so no party outside it sees answers or scores (below).

### Scorer obligations

- The vendor obligations (Assessment vendor integration) apply to scorers.
- No plaintext answers or scores in databases, logs, caches or analytics; they exist only while a result is being scored and sealed.
- Network addresses follow the operator logging rules.
- Packages are used only to score the assessments they were registered for, kept only while licensed, and never extracted, copied or shared.
- **Usage and statistics.** A scorer reports to each vendor only usage counts per package and month, and, if the vendor asks, item statistics aggregated over at least 20 results for that package. Nothing per student or per result.
- **Certification.** The steward certifies scorers, with an independent audit every year against these obligations and P8.

### University-hosted scorers

A university may run a scorer for its own students, so no party outside the university sees their answers or scores. Its `scorer` entry has `kind` `university`.

- **Choosing it without telling the operator.** The connector names its university's scorer in the launch fragment, `s=<scorer-id>`, and the client keeps it with the course on that device. When the registry's `scoring_package` entry for the package named in the authorization lists that scorer, the client frames `<its origin>/pac/v1/frame` instead of the `frame_url` the operator returned, and otherwise the operator's. The operator issues the authorization as usual and never learns which scorer was used. The course-mode client's content security policy must allow frames from the scorer's origin.
- **Return.** The scorer returns the sealed result to its own university's connector, never to the operator: `POST <connector>/pac/v1/scorer-results` with `{ vendor_id, assessment_id, ciphertext, signature, scorer_key_id }`. It does not use the return handle. If returning fails, it releases the authorization so the student can try again.
- **Acceptance.** The connector accepts such a result only from the scorer it is configured with, registered with kind `university` and valid on the result's date. It checks the signature and the package's registration as for results in the feed, and finds the student by trying the per-assessment keys of the enrollments in courses where that assessment, or the book of that check, is placed. A result it has already stored is ignored.
- **What the student sees.** Results from a university scorer are not in the operator's feed, so a student on another device sees them only where the university shows them. The frame still shows the score at once.
- **Licence.** Listing a university scorer in a `scoring_package` entry is the vendor's licence for that university to hold the package. A vendor that does not list it leaves the university's students with the central scorers the entry lists.

### Re-run check

A sealed scorer result carries the student's answers, so a connector that holds the package can run it again with the shared runner (`pac-score/1`) and compare it with the result: the score, the maximum and each item's result must be equal. A connector may re-run every result, a sample, or none. When a re-run differs, the connector keeps the result, marks it, leaves it out of grades and reports it to the university for review. A connector holds a package only under the vendor's licence, on the same terms as a scorer; a vendor may instead allow re-runs only by an auditor bound by confidentiality, or none.

### Planned for later versions

- **Outside services.** Host functions (starting with AI model calls) that a scorer offers to packages that declare them, calling only steward-approved providers that keep no data, never an address a vendor or operator controls, with every request and response recorded in the sealed result. A `long` item kind for written answers, allowed only with such services and only where the university permits it.

## Results feed and retrieval

Each operator publishes all profile data as ciphertext through an open API, and universities retrieve it in bulk or by prefix so their queries reveal nothing.

### Open API

| Endpoint | Returns |
| --- | --- |
| `GET /feed/snapshots/{date}` | Daily snapshot of all records: `lookup_id`, ciphertexts, signatures, vendor key IDs |
| `GET /feed/prefix/{hex-prefix}?since={date}` | All records whose lookup ID starts with the prefix (minimum 3 hex characters) |
| `GET /registry/vendors` | The operator's mirror of the steward's registry log |

- No authentication is required; the API serves only ciphertext under unguessable lookup IDs.
- There is no endpoint that returns a single lookup ID's record.
- Prefix length is fixed by the specification so each response covers many profiles.

### Feed formats

- **Record.** One JSON object per record with `lookup_id`, `seq` (a per-profile sequence number), `kind` (`profile`, `event`, `check` or `assessment`), `date` (the day received), `ciphertext` and `signature`. Assessment and check records add `vendor_id` and the key that signed them: `vendor_key_id` for a vendor, `scorer_key_id` for a scorer. A `profile` record carries `sign_pub` and `enc_pub` instead of a ciphertext.
- **Snapshot.** `GET /feed/snapshots/{date}` returns `{ index, key_id, signature }`, where `index` is canonical JSON `{ format: "pac-snapshot/1", operator_id, date, parts: [{ url, records, sha256 }] }` and the signature is made with the operator's authorization key. Each part is gzip-compressed JSON Lines, sorted by lookup ID, with at most 100,000 records.
- **Prefix query.** In protocol v1 the prefix is exactly 3 lowercase hex characters (4,096 buckets). Other lengths are rejected. The request is `GET /feed/prefix/{p}?since=YYYY-MM-DD&cursor=…`. Responses are JSON Lines with `Content-Encoding: gzip`; when more records remain, the opaque cursor for the next page is in the `pac-next` response header.
- **Retention.** Each snapshot stays available until every profile it contains has expired.

### Retrieval

1. On a schedule (e.g. nightly), the connector downloads the snapshot or the prefixes covering its lookup IDs.
2. It keeps only records whose lookup IDs it issued and discards the rest.
3. It derives private keys from each code, decrypts events and results, and verifies vendor and scorer signatures. An assessment record names the vendor but not the assessment, so the connector tries the per-assessment key of each of that vendor's assessments placed in the student's course; only the right one opens it. Check records are opened the same way with the per-check keys of the chapters placed in the course. A result signed by a scorer counts only if the scorer's key was valid on the record's date and the result's `package` is registered for that assessment with that scorer allowed; a result signed by a vendor whose registry entry has `operator_id` does not count.
4. It attaches the data to the student. From this point it is an education record held by the university.
5. It ignores events under any lookup ID whose code it has rotated, from the rotation date.
6. A record that fails verification is logged and fetched again on the next run: the connector does not move its `since` date past it.

## Seats and blind tokens

Universities prepay per seat. Operators never bill by usage, because usage billing would link profiles to institutions. Prices are each operator's own.

### Phase 1: ungated course mode

- Course mode is open to any self-generated code; no seat token is required.
- Seat prices include an average share of course-mode costs.
- Abuse is limited by rate limits, per-profile storage caps and expiry of inactive profiles.

### Phase 2: gated course mode

1. University X buys N seats from an operator.
2. The university's token service creates N random tokens, blinds them, and sends them to the operator.
3. The operator signs the blinded tokens (RSA Blind Signatures, RFC 9474; Privacy Pass, RFCs 9576–9578) and records "University X: N issued."
4. The university unblinds the signatures and gives each student one token in the launch link.
5. At profile registration the operator verifies the signature and marks the token spent. It learns that a paid token was used, not which university bought it.

Requirements:

- Each operator uses one issuing key for all its customers, rotated per term or year, never per customer.
- Tokens are pure random values with no embedded metadata.
- Seat tokens are used only for course-mode registration; vendors receive operator authorizations instead.

### Refunds and reporting

- Unused seats are refunded when the university presents the unused tokens for cancellation.
- Public reporting is aggregate only, e.g. total profiles registered per term across all customers.

## University integration requirements

The university side issues codes, shows launch links, retrieves and decrypts the feed, and is the only place codes are linked to students. In most deployments, all of this is done by the university connector. The requirements after the connector subsection apply however the university side is built.

### University connector

The university connector is open-source software that the university deploys and operates on its own infrastructure. It connects to the LMS using standard LTI 1.3. It is the only component that holds both student identity and codes, and it works with any certified operator. Operators and assessment vendors never register as LTI tools, so no LMS provider needs to change anything and no outside party receives an LTI launch.

**Trust boundary.**

| Connection | Parties | Personal data |
| --- | --- | --- |
| LMS → connector (LTI 1.3) | Both operated by the university | Yes, but it stays within the university |
| Connector → operator's course-mode origin | Browser redirect with the code in the URL fragment | None. The code is random, and the fragment is never sent to a server |
| Connector ← results feed | Bulk download of public ciphertext | None. The connector sends nothing out except requests for public data |
| Student ↔ vendor or scorer | The operator's transport options | None. Only the anonymous authorization and the student's answers |
| University scorer → connector | Sealed results, inside the university | None beyond what the university holds anyway |

Because the connector runs under the university's control, it acts for the institution. FERPA sees the code-to-student mapping as held by the school. The university reviews the connector's code instead of negotiating a data agreement with a vendor.

**Functions.**

- **Launch.** It receives LTI 1.3 resource-link launches. It issues or looks up the student's code for that course and term. It then opens the configured operator's course-mode origin in a new tab, with the code (and seat token, in phase 2) in the URL fragment, showing the code words first.
- **Content placement.** It supports LTI Deep Linking. Instructors use it to place readings (book, pinned edition, chapter) and assessments (vendor ID, assessment ID) in their course. A placement holds no code, student data or operator address, so it stays valid if the university changes operators.
- **Copy-forward.** Placements survive the LMS's own course copy. A copied course gets fresh codes and seats when students first launch it, so a returning student cannot be linked to an earlier attempt.
- **Edition prompt.** The first time an instructor opens a reading placement in a course (a new course, or one copied from an earlier term) and the operator's catalog has a newer edition of that book, the connector lists every reading of that book in the course that would change and asks once whether to move or keep. Editions compare numerically by dot-separated parts (`1.10` is newer than `1.9`). A chapter missing from the new edition stays on its old edition.
- **Retrieval and grades.** It pulls the results feed by snapshot or prefix and decrypts and verifies results, and accepts results from its university's own scorer, if it has one (University-hosted scorers). It may re-run scorer results (Re-run check). It writes scores to the gradebook through LTI Assignment and Grade Services.
- **Grades.** A graded reading placement scores the best comprehension-check result for its chapter as a percentage, or 100 once the chapter is marked complete if it has no check. A graded assessment placement scores the best result as a percentage. Attempts are unlimited in protocol v1, and the connector says so ("students may retake; the best score counts") when an instructor places a graded item.
- **Seat tokens.** In phase 2, it runs the blind-token service.
- **Student rights.** It supports inspection and amendment requests from decrypted data.

**Operator profile.** The connector is not tied to any operator. It holds one profile for each certified operator, taken from the steward's operator registry. The university picks an operator for the whole institution or for each course. A profile contains:

- The course-mode origin (e.g. `https://privacourse.com`).
- The results feed endpoint.
- The client release manifest and the pinned client hash.
- The operator's authorization-signing key, checked against the operator registry.
- In phase 2, the seat-token issuer key and seat-purchase endpoint.
- A catalog URL listing the books, editions and vendors the operator offers.

Each operator also publishes `operator.json` on its API (`operator_id`, `course_mode_origin`, `feed_endpoint`, `catalog_url`, `client_manifest_url`, `auth_key` with `key_id` and `public_key`, and `profile_expiry_days`). The connector takes the course-mode origin, feed endpoint and key from the registry's operator entry (and the catalog and manifest URLs when the entry has them), refuses an operator the registry does not list, and uses `operator.json` only for the rest.

Adding an operator means adding a profile. No connector code changes.

**Switching operators.**

- **Term boundaries.** A university switches operators only between terms. Codes already issued stay with their original operator until the term ends.
- **Placements carry over.** Placements name only books, editions and assessments, so they carry over unchanged. The connector flags any placement the new operator's catalog does not offer.
- **Feed availability.** The outgoing operator keeps serving its feed until its published profile expiry date, so the university can pull final data. This is a certification requirement.
- **Multiple operators.** A university may use different operators for different courses at the same time.

**Verifiable properties.**

- **No uploads outside the university.** Apart from calls to the university's own LMS (signing keys, access tokens and grade posting), the connector's only outbound traffic is downloading public data: the configured operators' feeds and client manifests, and the steward's registry. Universities can enforce this with egress rules and confirm it in network logs.
- **Reproducible builds.** Releases are open source with published hashes, so a deployment can be matched to the reviewed source.
- **Client pinning.** The connector can pin a hash of the course-mode client release. It refuses to redirect students to a client version that does not match the published reproducible build. It fetches the client release manifest again at least every 15 minutes, and at once when its cached copy disagrees with the pin.
- **Data minimization.** It requests no LTI scopes beyond launch, Deep Linking and grade services. It does not request roster access (NRPS) or personal fields it does not need.

**Deployment.**

- **Cloudflare.** Deployed from a published release into the university's own Cloudflare account (Worker and D1). No outside service holds access to that account.
- **Container.** A container image for the university's AWS, Azure, Google Cloud or on-premises servers.
- **Hosting stays on the university's side.** The connector runs on infrastructure the university controls, on a hosting provider the university already uses as its own processor, or as a module bundled by its LMS provider (see below). No operator ever hosts the connector for a university. Doing so would make the operator a trusted third party holding the code-to-student mapping.

**LMS compatibility.** The connector relies only on LTI 1.3 Core, Deep Linking and Assignment and Grade Services. Canvas, Moodle, Brightspace, Blackboard, Schoology and Sakai all support these. Registration differs by platform (for example, Canvas developer keys, LTI Dynamic Registration, and Anthology's developer portal for Blackboard). The project maintains a tested setup guide for each LMS.

**LMS-bundled connectors.** An LMS provider may ship a conforming connector as a first-party LTI tool alongside its product. Instructure already ships features such as New Quizzes this way. The university turns the module on, so there is no software to deploy and no new party to approve.

- **No new party.** The provider already acts as a school official under the university's existing contract, so no new party receives student data. Core LMS behavior is unchanged, and the module uses only standard LTI.
- **Verification becomes contractual.** The university cannot set egress rules on the provider's infrastructure, so the no-uploads property is backed by contract and independent audit rather than enforced by the university's network.
- **Analytics separation.** The remaining way to re-identify students would be the LMS provider combining its data with an operator's. A bundled connector must keep codes, lookup IDs and item-level results out of the provider's analytics, data-export and AI-training products. The provider's contract with the university must forbid sharing them with operators or vendors.
- **Optional path.** Bundling needs each LMS provider's agreement. The self-hosted connector remains the baseline, so any university can adopt PAC without a provider's permission. Providers may adopt the open-source reference connector or build their own.

**Connector conformance profile.** Every connector, however it is hosted, must meet this profile to be certified. Universities then approve a conformance claim rather than a specific product.

- **Test vectors.** Passes the specification's test vectors for code generation, key derivation, code words, feed decryption and signature verification.
- **Limited outbound traffic.** Apart from the university's own LMS, outbound traffic is limited to operators' results feeds and client release manifests, and to the steward's registry. Telemetry and error reports contain no codes, lookup IDs, keys or results.
- **No identity to operators or vendors.** Launch, identity and course data never go to any operator or vendor. The redirect carries the code only in the URL fragment, with `Referrer-Policy: no-referrer`.
- **Minimal LTI scopes.** Requests only launch, Deep Linking and Assignment and Grade Services. Requests no roster access (NRPS) and no optional personal claims.
- **Analytics exclusion.** Codes, lookup IDs, derived keys and item-level results stay out of analytics, data warehouses, export products and AI training. Only final scores written to the gradebook join the LMS's normal data.
- **Records handling.** The code-to-student mapping is stored as an education record, with access logging and deletion on the university's retention schedule. The connector offers retention settings for decrypted results, codes retired by rotation (with their results) and its audit log; the university chooses the values, and nothing is deleted unless it sets them.
- **Required behaviors.** Enforces client hash pinning, code rotation, copy-forward with fresh codes, and support for inspection and amendment requests.
- **Operator neutrality.** Supports operator profiles for any certified operator, and never hard-codes or prefers a particular operator.
- **Evidence.** A self-hosted deployment shows a reproducible build matching a certified release. A bundled or hosted connector passes an annual independent audit against this profile.

**Without the connector.** A university that will not deploy software can distribute codes through the registrar or bookstore and import grades from a CSV export that a university-run script decrypts. The privacy properties are the same, but the process is manual.

**Trade-off.** With a self-hosted connector, the university operates software instead of trusting a vendor, and someone must deploy it, apply updates and review each release. An LMS-bundled connector removes that work. In exchange, the no-uploads property becomes a contractual commitment instead of something the university can verify.

### Code issuance

- Generate one code per student per course enrollment with a cryptographically secure generator.
- Store the code-to-student mapping only in the university connector, the LMS or another university-run service, protected as an education record.
- Support rotation: issue a new code, record the rotation date, ignore old-code events after it.

### Placement parameters

Connectors store placements as LTI resource links with these custom parameters, so placements keep working if a university changes to another connector implementation:

- `pac_kind`: `reading` or `assessment`.
- Readings: `pac_book`, `pac_edition`, and optionally `pac_chapter`.
- Assessments: `pac_vendor` and `pac_assessment`.

No other PAC data goes in custom parameters, and never a code, lookup ID or operator address.

### Launch

- Show the launch link with the code (and seat token, in phase 2) in the URL fragment: `c` (code), `t` (seat token), `s` (the university's own scorer, if it has one), and for readings `e` (edition) and `ch` (chapter), as in `/book/<book-id>#c=…&e=1.0&ch=3`; assessments open `/assessment/<vendor-id>/<assessment-id>#c=…`. Edition and chapter are not secret, but the fragment keeps them out of operator logs.
- Show the code words beside the link.
- Any LTI launch ends at the university connector, which then sends the browser to the operator with a plain link. Operators are never LTI tools, so no course context or user ID reaches them.
- Never put the student's name or any other LMS data in the link.

### Retrieval

- Pull the feed by snapshot or prefix on a schedule; never query single lookup IDs.
- Decrypt and verify locally; reject results with unknown or revoked vendor keys.
- Pull final data before the published profile expiry date.

### Phase 2 token service

- Generate, blind, submit and unblind seat tokens; store unblinded tokens until distributed.
- Present unused tokens for refund at term end.

### Student rights and policy

- Handle inspection and amendment requests (34 CFR 99.10, 99.20) from decrypted data, including item-level results.
- Offer an alternative assignment path where institutional policy requires one.
- Obtain the operator's written no-re-identification commitment before use.

### Reference implementation

The university connector is the open-source reference implementation of every requirement in this section, and it passes the specification's test vectors. The project also publishes a standalone token service and the CSV decryption script for universities that do not deploy the connector.

## Student hubs (optional extension)

A student who runs a UseMyCloud personal hub can link it to course mode. A hub is a Worker and database, with an optional file store. It runs either in the student's own Cloudflare account (a self-run hub) or in UseMyCloud's account as a paid managed hub. Both behave the same to course mode. It holds the student's own copies and preferences. It adds no anonymity and takes no part in delivering or grading assessments. Course mode works fully without one. Operators may support this extension but are not required to.

**Relationship to the user-held store specification.** How a site reads and writes a person's store is being defined in a separate, general-purpose open specification that Availabooks starts and later hands to a neutral steward (the User-Held Store Specification, in draft). It stays outside PAC so that PAC stays accountless, a PAC operator need not implement a store, and a store provider need not be PAC-certified. Once it reaches 1.0, this section becomes the PAC profile of it, kept here under PAC's stewardship: the store follows the specification's core with its encryption part required, and PAC adds the rules below (isolated origin, the address never leaving the browser, no pushes, the display rule, and stores staying optional).

> **In short:** Availabooks is drafting a small, open protocol for user-held storage. useMyCloud, Teather and other providers can implement it, and it's designed to map onto the W3C Linked Web Storage standard. Once LWS is mature, the general core moves there, and Availabooks keeps only the education profiles, with the PAC profile kept here in PAC.

### What the hub holds

- The display name, synced across devices.
- Notes, highlights and reading progress.
- Decrypted copies of the student's own results. The client pulls these from the results feed and writes them to the hub, giving the student a portfolio that outlasts the term and the operator itself.
- Practice feedback generated with the student's own Workers AI allowance, labeled as ungraded.

Course codes are not stored in the hub. Each device still receives the code from the LMS link.

### Connection rules

- **Browser only.** The hub is reached only from the operator's browser code, through the hub's `/connect` consent flow. The grant is bound to the operator's origin and limited to the `data` scope, plus `files` only if the student exports a portfolio.
- **The hub address never leaves the browser.** The hub address and token are kept in local storage. They are never sent to operator servers, vendors or the LMS, and never put in a URL, log or error report. A hub address is a stable identifier that often contains the student's name, so a leak would link a profile to a person.
- **No directory lookups.** The student types their hub name. The operator never uses the usemycloud.org email directory.
- **Isolated origin.** Hub calls run in a separate origin under the operator's control (e.g. `hub.<operator-domain>`), loaded in a hidden frame that exchanges messages with the course-mode client. Only that origin's CSP allows `connect-src https://*.workers.dev`, so the main client keeps its strict CSP and cannot send data to arbitrary endpoints.
- **Client-side encryption.** Everything written to the hub is encrypted in the browser with a hub data key. The client generates this key and wraps it with the student's passkey (WebAuthn PRF extension) or a recovery phrase. The hub, whoever hosts it and Cloudflare hold only ciphertext.

### Display rule

Personal data from the hub is rendered only by the operator's page code, outside any vendor iframe. With transport option A, it appears around the vendor frame and never inside it. With option C, the client merges vendor items and personal data in one view. Vendor code never runs in a context that can read hub data.

### Not used for

- **Receiving pushes.** Vendors and operators never send data to a hub, because that would require knowing its address. The client pulls instead.
- **Anonymity routing.** Hubs do not relay other students' payloads. Codes and encryption already keep identity from vendors, and the OHTTP relay hides network addresses.
- **Grading.** Anything computed on infrastructure the student controls can be altered by the student. Graded results come only from vendor-signed results in the feed.
- **Requirements.** No course may require a hub. Requiring one would force students to accept Cloudflare's terms or pay UseMyCloud to take a course.

### Decision: hubs stay optional

No operator may require a hub, for any course or any graded work. This was weighed against what a universal hub would offer and kept.

**What requiring one would gain.** Every student would keep a portfolio after the operator's data expires; student-held, verifiable scores would cover everyone; operators could delete their own copies sooner; and AI study features could run on each student's hub allowance rather than the operator's.

**Why it is still not allowed.**

- **It breaks accountless coursework.** Every student would need a Cloudflare account or a paid UseMyCloud account before doing graded work.
- **It gives UseMyCloud enrollment data.** A managed hub's host sees which operator a student approved and when they write. With every student on a hub, UseMyCloud would learn who takes which operator's courses, which undermines P7 if the same people run a publisher and UseMyCloud.
- **It ties an open protocol to one company.** A nonprofit-stewarded protocol requiring one company's product raises private-benefit and competition concerns and works against operator portability.
- **It adds a hidden cost or terms barrier.** Students would accept Cloudflare's terms or pay UseMyCloud on top of a seat. Younger students and school-managed accounts may be unable to do either.
- **It changes the FERPA analysis.** Once coursework depends on the hub, its host starts to look like a party acting for the operator, not a store the student chose.
- **It adds failure points.** A hub outage or a lost passkey and recovery phrase would block coursework, not just personal copies.

**How the gains are pursued instead.**

- Operators make hubs worth having (portfolio, AI study help) without requiring them.
- An operator may delete a student's data early once the university has pulled the feed and the client confirms a hub holds a copy.
- If a future version lets courses require anything, it will be a store that conforms to the PAC profile of the user-held store specification, which UseMyCloud, Teather and others can each implement, with an operator-run fallback for students who can't open an account. Universal student-held scores wait for that interface.

### Records and separation

- **Student-held copies.** Copies in a student's hub belong to the student. They are not records maintained by the institution or a party acting for it. The student may keep, export or delete them, and the operator's expiry schedule does not reach them. The client tells students this when they link a hub.
- **No shared infrastructure.** UseMyCloud and operators share no accounts, logs, analytics or infrastructure, and usemycloud.org receives nothing about course-mode use. A managed hub is the one exception, and only to the extent of what any hub host sees: the operator origins the student approved, and when and how much is written, never the content.

## Content publishers

A content publisher licenses books to operators. Nothing a publisher runs may observe or link course activity.

### Signed release bundles

Publishers deliver content to operators only as signed release bundles, which operators mirror and serve from their own hosting. Course-mode pages never load books, images or fonts from a publisher-controlled host.

- **Content-addressed.** Every file is named by its SHA-256 hash. A manifest lists the book ID, edition, each file's path and hash, and the license terms.
- **Signed.** The publisher signs each manifest with an Ed25519 release key. The public key is published on the publisher's site and in the steward's registry, and key rotations go in an append-only log.
- **Bulk transfer only.** Operators pull whole releases through an authenticated feed or object-storage sync. Per-reader requests never reach the publisher, so it learns only that an operator downloaded a given edition.
- **Immutable editions.** A published release never changes. Corrections ship as a new point release. Courses pin an edition for the term, and LMS placements name that edition. An operator may tell students a newer edition exists but never switches editions in the middle of a term.
- **Stable identifiers.** Publishers keep a stable book ID and edition scheme so placements and assessments point to the right edition.
- **Verified in the client.** The course-mode client checks each file against the signed manifest and refuses to display anything that fails. This stops the operator, its CDN, or an attacker from altering the text.
- **Costs stay with the operator.** Operators pay all hosting, CDN and bandwidth costs for course mode, so a nonprofit publisher does not subsidize a for-profit operator.

**Manifest format.**

- `manifest.json` is canonical JSON with `format` (`pac-bundle/1`), `publisher_id`, `book_id`, `edition`, `published` (a date), `license`, `files` (each with `path`, `sha256`, `size` and `media_type`) and `toc` (each with `chapter`, `title` and `path`).
- `manifest.json` also carries `attribution`, the credit line the publisher requires, and `free_url`, the HTTPS address of the title's free version on the publisher's site. `free_url` is required when the publisher offers the title free and omitted otherwise. Both are covered by the signature. Operators show them wherever the book appears: before purchase, on the course's first screen and in the reader's book menu. They open `free_url` in a new tab with `rel="noreferrer noopener"` and add no parameters, so the publisher cannot tell a course reader from any other visitor.
- Files are stored at `files/<sha256>`, with the hash in lowercase hex.
- `manifest.sig` holds the Ed25519 signature over the manifest's canonical bytes, base64url, together with the signing key's `key_id` (the SHA-256 of the public key, in hex). The key must be a current `publisher_key` entry in the registry.

### Separation from course activity

- Publishers do not accept, store or look up course codes, seat tokens, lookup IDs or code words anywhere on their sites.
- Publishers do not offer "take the quiz" buttons, embedded assessments or course features inside their own readers.
- No shared cookies, analytics, tag managers, CDN logging pipelines or ad pixels between publishers and operators.
- Publishers receive no per-profile, per-code or per-redemption data from operators; royalty reports are aggregate.
- Publisher reader accounts are never linked to an operator in any way, including "import my notes" or "continue in course mode" features that pass a session.
- Links from a publisher's site to an operator (e.g. "Using this book in a course?") use `rel="noreferrer"` and carry no account data.
- Reading on the publisher's own site stays possible without an account. Its reader analytics stay coarse and short-lived, with no institutional affiliation collected.

### Rejected alternatives

- **Serving directly from the publisher's site.** Browsers send the operator's `Origin` header on cross-origin fetches, and the page cannot suppress it. Together with IP addresses and request timing, that would let the publisher tell course-mode reading apart from ordinary reading. It could then link reader accounts to course enrollment, or line up fetch timing with events in the results feed. The only protection would be a promise not to log.
- **A shared, cookie-free content domain** (e.g. `content.<publisher-domain>` on a third-party CDN). This is better than direct serving, but readers' IP addresses still reach the publisher or its CDN, and privacy rests on a logging policy rather than on the architecture. It is not used.

## Operator requirements

Every certified operator keeps network data out of durable logs and makes its client code verifiable, because those are the remaining ways the privacy model could fail.

### Logging

- Course-mode endpoints do not write IP addresses to logs; rate limiting uses addresses in memory only.
- Where a log needs an address (e.g. abuse investigation), truncate it (/24 for IPv4, /48 for IPv6) and keep it no longer than 7 days.
- Configure CDN, WAF and load-balancer logging to the same rules.
- Course-mode logs are a separate pipeline with separate retention, never joined with any other dataset.
- No browser fingerprinting or device-ID libraries anywhere.

### Client integrity

- The course-mode client is open source.
- Builds are reproducible; each release publishes its version and hash in a client release manifest.
- Strict Content Security Policy and no external scripts; any unavoidable external asset uses Subresource Integrity.
- Independent security and privacy audits at least annually, with published summaries.

**Client release manifest.** Each client release publishes `/.well-known/pac/client-release.json` on the course-mode origin. It is canonical JSON with `format` (`pac-client-release/1`), `version`, `released`, `source` (repository URL and commit) and `files` (each with `path` and `sha256`). A detached signature, `client-release.json.sig`, is made with the operator's authorization key. The operator's registry entry points to the manifest, and connectors pin its SHA-256. The client loads only files the manifest lists.

### Data handling

- No plaintext event or score storage; verified by audit.
- No scoring. Assessments and comprehension checks the operator writes are scored by a scorer (P8), and the operator offers no endpoint that receives answers.
- Encrypted backups follow the same expiry schedule as live data.
- A published list of subprocessors (hosting, CDN, relay).
- No monetization of course-mode data in any form.

### Availability and portability

- A published service-level commitment, since reading and all assessments depend on the operator.
- Feed and vendor API formats follow this specification exactly, so another certified operator can take over.
- After a university leaves, the operator keeps serving its feed until the published profile expiry date.

### Accessibility

- WCAG conformance for the client and all vendor content; a VPAT available to universities.

### Commitments to universities and vendors

- A short written commitment to each university: no re-identification, separate logs, retention limits, subprocessor list, audit summaries.
- Vendor obligations (see Assessment vendor integration) flowed down by contract.
- Privacy claims describe the service as private by design and pseudonymous, never "anonymous".

## Stewardship and certification

The steward keeps PAC open and independent of any one operator. Availabooks is the steward.

### Protocol stewardship

- Publish and version this specification, test vectors and word lists under an open license, with a public change process.
- Operate the shared vendor key registry and operator registry as append-only, publicly auditable logs, publish how to run mirrors, and publish the list of witnesses (Registry log format), recruiting at least two independent of the steward before protocol v1 is final.
- Keep the protocol independent of any one operator. No operator has a veto or exclusive say, and proposed changes are open for public comment.
- Fund stewardship from certification fees and grants, so it does not depend on any single operator's royalties.
- Hold the "PAC" name and allow its use only for conforming implementations.

### Certification

- Own and operate a certification mark for conforming operators, currently "Availabooks Certified Course Platform".
- Publish the certification requirements: conformance to this specification, the operator requirements above, separate infrastructure from any publisher, and an annual independent privacy audit.
- Certify university connector implementations (self-hosted releases, LMS-bundled modules and consortium-run services) against the connector conformance profile.
- Certify scorers against the scorer obligations and P8, with an independent audit every year, and register their keys and the scoring packages vendors submit.
- Grant, review and withdraw certification; any qualifying operator may apply. Withdrawals are recorded as revocations in the registry log.
- Set certification fees to cover audit and administration costs.

## Open questions

- Which transport option will the first assessment vendors support, and is there demand for the OHTTP relay at launch?
- Is a fixed 3-character prefix (4,096 buckets) right for both small and large universities, and what snapshot cadence keeps downloads affordable?
- Should student-hub support ship at launch, and is WebAuthn PRF support broad enough to wrap hub data keys with passkeys, or is a recovery phrase needed as the default?
- Does Blackboard's developer-portal registration work for many separately hosted connector instances, or is a registration needed for each institution?
- Who maintains the connector long term (the steward, a foundation, or a university consortium), and how are security fixes delivered to university-run deployments?
- Will LMS providers bundle a conforming connector, given that PAC routes assessments to outside vendors that may compete with their own marketplaces? Which provider should be approached first?
- Do "PAC" and "PacPort" clear trademark review, and which domain should the specification live at?
- Should the certification mark carry the PAC name instead of the Availabooks name?
- Who runs registry mirrors at launch, before a second operator exists?

This specification is not legal advice. An education-privacy lawyer should review it before adoption.
