# PAC and PacPort: notes for AI assistants

<!-- ed-tech-family:start -->
## Project family

This project is one of several that work together. Its design docs are in `docs/` (start with `docs/design.md`); edit
them here, and a GitHub Action copies them to the `technology-learning-company/ed-tech-design` repo. That repo holds the map of every
project, copies of all their docs (`projects/<name>/`) and the specs they share.

- The developer's clone of ed-tech-design is at the path in the `ED_TECH_DESIGN` environment variable. If it isn't
  set, ask the developer; they can clone it with `gh repo clone technology-learning-company/ed-tech-design` and set the variable.
- Run `git pull` there before reading. Read its `README.md` before work that touches another project, and its
  `CONVENTIONS.md` before changing docs.
- Never edit its `projects/` folder; edit docs in their own repo.
- Link to other repos with GitHub URLs, never local paths. Don't assume any other repo is cloned.
<!-- ed-tech-family:end -->

## This repo

- `spec/` is the published PAC Specification (CC BY 4.0); the code is Apache-2.0. The working draft of the spec is
  `pac-spec.md` in ed-tech-design. When a normative change is made, make it in both.
- Every protocol computation goes through `@pacport/core`. After changing it, run `npm run vectors`, then
  `python -I spec/crosscheck/check_vectors.py` (needs PyNaCl); CI fails if the vectors are stale.
- Word lists and vectors are drafts until v1 is published; after that they are never edited (changes ship as v2).
- Raw codes, private keys, names and LMS identity must never reach a log, an error message, a URL query or any
  request to an operator or vendor.
- Commits need a DCO sign-off (`git commit -s`).
- Choices made where the spec is silent go in `docs/implementation-notes.md`.
