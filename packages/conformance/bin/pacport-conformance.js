#!/usr/bin/env node
// pacport-conformance operator <api-url> [--origin <course-mode-origin>]
//   Black-box checks of an operator API. Creates one throwaway profile with a random code and deletes it.
// pacport-conformance validate <schema> <file.json>
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { checkOperator, validate, SCHEMAS } from '../src/index.js';

const { values, positionals: [cmd, a, b] } = parseArgs({ allowPositionals: true, options: { origin: { type: 'string' } } });
if (cmd === 'operator' && a) {
  const results = await checkOperator(a, { origin: values.origin });
  for (const r of results) console.log(`${r.ok ? 'pass' : 'FAIL'}  ${r.id.padEnd(32)} ${r.detail}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
} else if (cmd === 'validate' && a && b) {
  const errors = validate(a, JSON.parse(readFileSync(b, 'utf8')));
  console.log(errors.length ? errors.join('\n') : 'valid');
  process.exit(errors.length ? 1 : 0);
} else {
  console.error(`usage: pacport-conformance operator <api-url> [--origin <origin>]\n       pacport-conformance validate <${SCHEMAS.join('|')}> <file.json>`);
  process.exit(2);
}
