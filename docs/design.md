# PAC and PacPort Design

Dec 22, 2026 · PacPort contributors

PAC (Protocol for Accountless Coursework) lets universities assign textbooks, reading analytics and third-party
assessments while no party outside the university can tell which person did the work. A secret course code, issued by
the university, stands in for login, keys and identity. PacPort is PAC's open-source reference implementation: the
code universities, operators, vendors and publishers run so they don't each build the cryptography and LTI plumbing
themselves.

Code: this repo (GitHub: `theGove/pac`). The specification is
[spec/spec.md](https://github.com/theGove/pac/blob/main/spec/spec.md); package READMEs and the
[repository README](https://github.com/theGove/pac/blob/main/README.md) cover use. This doc covers what the project is
for, the choices behind it, how it fits the other projects, and what is still open. Status as of December 22, 2026.

## Where it runs

Nothing is in production. A test deployment runs on four machines, one per party, in Docker behind Caddy: the
connector next to a development Canvas LMS (the university); the test steward, which countersigns the parties'
registry entries and publishes the registry (a tlog-tiles log cosigned by a test witness, and the same entries as
a signed list); the development operator and the course-mode client on a third; and the scorer, a sample
assessment vendor and a sample publisher on a fourth. Each party makes and keeps its own key on its own machine
and signs its own entry; the operator signs its client and scoring packages, and the publisher its bundle, there.
See [deploy/container](https://github.com/theGove/pac/tree/main/deploy/container) and
[deploy/split](https://github.com/theGove/pac/tree/main/deploy/split). The machines have one owner, so they show
where the parties are separated, not that they are independent. How to connect a Canvas is in
[setup-canvas.md](setup-canvas.md).

## The pieces

| Package | Who runs it | What it does |
| --- | --- | --- |
| `spec/` | Steward | The specification, code-word lists, test vectors, and a Python (PyNaCl) cross-check of every vector |
| `@pacport/core` | Linked into everything | Codes, key derivation, code words, sealed and signed records, canonical JSON, bundle checks |
| `@pacport/connector` | Each university | The LTI 1.3 tool: issues codes, launches course mode, reads the results feed, writes grades; also `pacport-csv` |
| `@pacport/client` | Operators | The course-mode web app: no login, book content checked against signed manifests |
| `@pacport/publisher` | Publishers | Builds, signs and verifies release bundles |
| `@pacport/registry` | Steward; read by everyone | Signed registry entries for operators, vendor keys, publisher keys, scorers and scoring packages, and the checks on them |
| `@pacport/vendor-sdk` | Assessment vendors | Checks operator authorizations, seals and signs results, returns them to the operator |
| `@pacport/scorer` | Scorers; vendors build packages with it | Scoring packages (signed manifest, items, answer key, WebAssembly module), the shared runner, a stock fixed-answer module, and the scorer service that runs packages for vendors and operators |
| `dev-operator` | Developers | A small operator for tests and the test deployment, not for production |
| `dev-vendor` | Developers | A sample assessment vendor, framed in course mode (transport option A) |

## How it works

1. An instructor places a reading or a vendor assessment through LTI Deep Linking. The placement names only book,
   edition and chapter, or vendor and assessment.
2. A student opens it in the LMS. The connector finds or issues their code for that course, shows three code words,
   and opens course mode in a new tab with the code in the URL fragment, which browsers never send to a server.
3. Course mode derives a lookup ID and keys from the code, registers the profile with the operator (lookup ID and
   public keys only), and records events sealed to the student's own key.
4. For an assessment, course mode derives a per-assessment key and asks the operator for a signed authorization
   that carries that public key and a return handle but no lookup ID. The vendor's page runs in a sandboxed frame,
   scores the answers, seals the result to the per-assessment key, signs it, and sends it to the operator.
   Comprehension checks, and any assessment the operator writes itself, go the same way through a **scorer**: a
   separate party that runs the author's scoring package (WebAssembly, no imports) and signs the result, so the
   operator never sees an answer or a score (P8).
5. The operator publishes every record as ciphertext. The connector downloads 3-character prefix buckets, keeps the
   records it issued, decrypts and verifies them (vendor and scorer signatures, and scorers' packages, against the
   steward's registry), and posts scores
   through Assignment and Grade Services.

## Design choices

- **One crypto core, checked against libsodium.** Every component calls `@pacport/core`, built on the noble
  libraries rather than libsodium's WebAssembly (which Cloudflare Workers can't load and reviewers can't read). A
  separate Python script reproduces every test vector with PyNaCl, so the JavaScript matches libsodium byte for byte.
- **One fetch-style handler per server.** The connector and dev operator are plain `Request → Response` functions.
  The connector has a Node adapter (SQLite) and a Cloudflare Workers adapter (D1); its database calls go through one
  async interface, so the logic is the same on both.
- **Egress is enforced in code.** All connector traffic goes through an allowlist built from configuration.
- **The client is plain modules with no framework,** so an auditor reads only it and `@pacport/core`.
- **One public repository** for the specification and the code, under `theGove` for now. Splitting them, and moving
  to a steward organization, is still open.
- Choices made where the specification is silent are listed in [implementation-notes.md](implementation-notes.md).

## How it fits the other projects

- **PAC Specification and PacPort design** (shared docs): the working drafts are
  [pac-spec.md](https://github.com/technology-learning-company/ed-tech-design/blob/master/pac-spec.md) and
  [pacport.md](https://github.com/technology-learning-company/ed-tech-design/blob/master/pacport.md). The published
  specification is the copy in this repo.
- **PrivaCourse** is to be the first certified operator; it runs PacPort's client and implements the operator side
  ([its design](https://github.com/technology-learning-company/ed-tech-design/tree/master/projects/privacourse)).
- **AvailaBooks** publishes the books that operators license as signed release bundles
  ([integration spec](https://github.com/technology-learning-company/ed-tech-design/blob/master/availabooks-privacourse-integration.md)).
- **useMyCloud** shares no code with PacPort. A student's hub is one possible store for the optional student hub
  extension, reached only through the
  [User-Held Store Specification](https://github.com/technology-learning-company/ed-tech-design/blob/master/user-held-store-spec.md).

## Status and history

| Date | Milestone |
| --- | --- |
| 2026-11-30 | Specification drafted |
| 2026-12-22 | Milestone 1 (core, vectors, cross-check) and milestone 2 (Canvas connector, client, `pacport-csv`) built and tested end to end against a real Canvas |
| 2026-12-22 | Milestone 3, first part: registry (as a signed list), vendor SDK, sample vendor, assessments through option A; a vendor quiz graded in Canvas end to end |
| 2026-12-23 | Scorers, phase A: the scorer role and P8 in the specification; scoring packages, the shared runner, a stock module built from AssemblyScript, the scorer service; comprehension checks moved off the dev operator; registry entries for scorers and packages; scorer conformance checks |
| 2026-12-23 | The test deployment split across three machines: the operator and client, and the scorer and sample vendor, each moved to their own server (`deploy/split`). The operator and client then moved to `privacourse.com` names and the scorer to a `usemycloud.org` name, with new keys (the old ones revoked); the connector now re-reads a moved operator's entry at once |
| 2026-12-23 | The test steward moved to a fourth machine (`deploy/split/steward.sh`); the university host now only builds its connector and pins the client release the steward built (`university.sh`). The connector tells students when course mode can't be reached instead of reporting a mismatch |
| 2026-12-24 | Each party in the test deployment makes its own key on its own machine and signs its own registry entry; the steward only countersigns, and revokes a superseded key from the day after its replacement starts. The connector no longer checks a stored feed record again |
| 2026-12-24 | Scorers, phase B: university-hosted scorers (named in the launch fragment, results straight to the university's connector) and the re-run check, in the specification and built |
| 2026-12-22 | Most of milestone 4: the registry log on tiles with witness cosignatures; publisher, vendor and operator keys from it; JSON Schemas; conformance suite v1 for operators, vendors, client releases and connectors; a Workers adapter for the connector; the edition prompt and retention |

What is built, and what is not yet, is in [implementation-notes.md](implementation-notes.md).

## Open questions

- Who is the steward organization, and when do the repositories move there?
- The 28 places where the draft specification was silent were written into it on December 23, 2026 (see [implementation-notes.md](implementation-notes.md)). Still open before v1: two independent witnesses and the final read of the word lists.
- Scorers ([decisions and plan](https://github.com/technology-learning-company/ed-tech-design/blob/master/pac-scorer.md)): phase A is built; university-hosted scorers and the re-run check (B), enclave scorers (C), and outside services with the `long` item kind (D) are next. useMyCloud runs the first central scorer, and P8 is not met until it is separate from PrivaCourse or another organization takes the role.
- Word lists v1 had a first review on December 23, 2026 (look-alikes, sensitive words, basic colors, a wildcard blocklist). The homophone rule was narrowed the same day to words that could fill the same slot, which let everyday words (bear, deer, horse, pear, bread) replace most obscure ones in `nouns1`; 22 less familiar words remain. A final read comes before freezing.
