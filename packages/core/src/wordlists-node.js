/** Loads a published word-list version from the spec folder (Node only). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseBlocklist, parseWordList } from './codewords.js';

export const SPEC_DIR = fileURLToPath(new URL('../../../spec/', import.meta.url));

export function loadWordLists(version = 'v1') {
  const read = (f) => readFileSync(new URL(`../../../spec/wordlists/${version}/${f}`, import.meta.url), 'utf8');
  return {
    version,
    adjectives: parseWordList(read('adjectives.txt')),
    nouns1: parseWordList(read('nouns1.txt')),
    nouns2: parseWordList(read('nouns2.txt')),
    blocklist: parseBlocklist(read('blocklist.txt')),
  };
}
