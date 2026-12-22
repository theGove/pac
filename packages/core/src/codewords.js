/**
 * Code words (spec: Code words). 4 bytes of HKDF with info pac/codewords/v1, read big-endian as n;
 * word 1 = adjectives[(n>>22)&1023], word 2 = nouns1[(n>>12)&1023], word 3 = nouns2[(n>>2)&1023].
 * A blocked phrase retries with info pac/codewords/v1/1, /2, ...
 */
import { hkdf, LABELS } from './derive.js';
import { PacError } from './errors.js';

/** Parses a published list file: one lowercase word per line. @param {string} text */
export function parseWordList(text, expected = 1024) {
  const words = text.split('\n').map((w) => w.trim()).filter(Boolean);
  if (words.length !== expected || new Set(words).size !== expected) throw new PacError('invalid_wordlist');
  return words;
}

/** Blocklist: one phrase per line, three words separated by single spaces; # starts a comment. */
export function parseBlocklist(text) {
  return new Set(
    text.split('\n').map((l) => l.replace(/#.*/, '').trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean),
  );
}

/**
 * @param {string} code
 * @param {{ version: string, adjectives: string[], nouns1: string[], nouns2: string[], blocklist: Set<string> }} lists
 * @returns {Promise<{ words: string[], listVersion: string, attempt: number, n: number }>}
 */
export async function codeWords(code, lists, maxAttempts = 64) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const info = attempt === 0 ? LABELS.codewords : `${LABELS.codewords}/${attempt}`;
    const b = await hkdf(code, info, 4);
    const n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
    const words = [lists.adjectives[(n >>> 22) & 1023], lists.nouns1[(n >>> 12) & 1023], lists.nouns2[(n >>> 2) & 1023]];
    if (!lists.blocklist.has(words.join(' '))) return { words, listVersion: lists.version, attempt, n };
  }
  throw new PacError('codewords_exhausted');
}

/** "Blue Otter Lantern" @param {string[]} words */
export const phrase = (words) => words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
