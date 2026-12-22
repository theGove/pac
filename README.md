# PAC: Protocol for Accountless Coursework

PAC lets universities assign textbooks, reading analytics and third-party assessments without any party outside the
university being able to tell which person did the work. Students use course materials with no account. A secret course
code, issued by the university, stands in for login, keys and identity. Only the university can connect a student to
their reading record and scores.

**Status: draft.** Nothing here is final, and the protocol may change in any way before 1.0.

## Contents

| Path | What it is |
| --- | --- |
| [spec.md](spec.md) | The PAC Specification |
| `wordlists/` | Code-word lists and blocklist (planned) |
| `vectors/` | Test vectors every implementation must pass (planned) |
| `schemas/` | JSON Schemas for records, feeds, manifests and registry entries (planned) |

## Implementations

PacPort, an open-source reference implementation (core library, university connector, course-mode client, vendor SDK,
publisher tooling, registry and conformance suite), is in development. Anyone may build another implementation;
conformance is judged by the test vectors and conformance checks, not by similarity to PacPort.

## Contributing

Open an issue to discuss a change to the protocol. Word lists and test vectors are never edited once published;
changes ship as a new version.

## License

The specification, word lists, test vectors and schemas are licensed under
[Creative Commons Attribution 4.0 International](LICENSE) (CC BY 4.0), so anyone may implement or republish them.
