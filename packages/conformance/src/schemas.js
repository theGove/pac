/** The specification's JSON Schemas (spec/schemas/v1), compiled once. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';

const dir = fileURLToPath(new URL('../../../spec/schemas/v1/', import.meta.url));
// CommonJS module: the class is both module.exports and its .default.
const Ajv2020 = /** @type {any} */ (Ajv2020Module).default ?? Ajv2020Module;
const ajv = new Ajv2020({ allErrors: true, strict: false });
const names = readdirSync(dir).filter((f) => f.endsWith('.json'));
for (const f of names) ajv.addSchema(JSON.parse(readFileSync(dir + f, 'utf8')));
const base = 'https://github.com/theGove/pac/blob/main/spec/schemas/v1/';

export const SCHEMAS = names.map((f) => f.replace(/\.json$/, ''));

/** @returns {string[]} errors, empty when valid */
export function validate(name, value) {
  const v = ajv.getSchema(base + name + '.json');
  if (!v) throw new Error(`no schema ${name}`);
  return v(value) ? [] : v.errors.map((e) => `${e.instancePath || '/'} ${e.message}`);
}
