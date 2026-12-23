/**
 * The stock scoring module (modules/stock): fixed answers for the item API's kinds. Its data.bin is
 * canonical JSON { "<item id>": { "answer", "tolerance"? } }; short answers may list several accepted strings.
 */
import { readFileSync } from 'node:fs';
import { PacError } from '@pacport/core';

export const STOCK_MODULE = () => readFileSync(new URL('../modules/stock/stock.wasm', import.meta.url));

/** Splits items that carry their answers into public items and the stock module's answer key. */
export function splitAnswerKey(itemsWithAnswers) {
  const items = [];
  const key = {};
  for (const { answer, tolerance, ...it } of itemsWithAnswers) {
    if (answer === undefined) throw new PacError('invalid_package', `item ${it.id} has no answer`);
    key[it.id] = tolerance === undefined ? { answer } : { answer, tolerance };
    items.push(it);
  }
  return { items, key };
}
