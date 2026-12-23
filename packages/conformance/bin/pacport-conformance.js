#!/usr/bin/env node
// pacport-conformance operator <api-url> [--origin <course-mode-origin>]
//   Black-box checks of an operator API. Creates one throwaway profile with a random code and deletes it.
// pacport-conformance vendor <operator-api-url> [--vendor <id>] [--assessment <id>] [--steward-key <base64url>] [--origin <origin>]
//   Black-box checks of an assessment vendor (option A), through a cooperating operator. Submits empty
//   answers with a throwaway profile, which it deletes.
// pacport-conformance scorer <operator-api-url> [--vendor <id>] [--assessment <id>] [--steward-key <base64url>] [--origin <origin>]
//   The same for a scorer, on an assessment or comprehension check the operator says a scorer runs.
// pacport-conformance client <operator-api-url> [--steward-key <base64url>]
//   Checks the operator's course-mode client release: signed manifest, served files, CSP. Reads only.
// pacport-conformance connector <connector-url>
//   Checks what anyone can reach on a university connector: keys, refusals, guards, headers. Changes nothing.
// pacport-conformance validate <schema> <file.json>
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fromB64u } from '@pacport/core';
import { checkClient, checkConnector, checkOperator, checkScorer, checkVendor, validate, SCHEMAS } from '../src/index.js';

const { values, positionals: [cmd, a, b] } = parseArgs({ allowPositionals: true, options: { origin: { type: 'string' }, vendor: { type: 'string' }, assessment: { type: 'string' }, 'steward-key': { type: 'string' } } });
if (['operator', 'vendor', 'scorer', 'client', 'connector'].includes(cmd) && a) {
  const results = cmd === 'connector' ? await checkConnector(a)
    : cmd === 'operator' ? await checkOperator(a, { origin: values.origin })
    : cmd === 'client' ? await checkClient(a, { stewardKey: values['steward-key'] ? fromB64u(values['steward-key']) : undefined })
    : await (cmd === 'scorer' ? checkScorer : checkVendor)(a, { origin: values.origin, vendorId: values.vendor, assessmentId: values.assessment,
      stewardKey: values['steward-key'] ? fromB64u(values['steward-key']) : undefined });
  for (const r of results) console.log(`${r.ok ? 'pass' : 'FAIL'}  ${r.id.padEnd(32)} ${r.detail}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
} else if (cmd === 'validate' && a && b) {
  const errors = validate(a, JSON.parse(readFileSync(b, 'utf8')));
  console.log(errors.length ? errors.join('\n') : 'valid');
  process.exit(errors.length ? 1 : 0);
} else {
  console.error(`usage: pacport-conformance operator <api-url> [--origin <origin>]\n       pacport-conformance vendor <operator-api-url> [--vendor <id>] [--assessment <id>] [--steward-key <key>]\n       pacport-conformance scorer <operator-api-url> [--vendor <id>] [--assessment <id>] [--steward-key <key>]\n       pacport-conformance client <operator-api-url> [--steward-key <key>]\n       pacport-conformance connector <connector-url>\n       pacport-conformance validate <${SCHEMAS.join('|')}> <file.json>`);
  process.exit(2);
}
