/**
 * The shared runner (spec: Scorers, Scoring packages). Checks a scoring module and runs it under the
 * pac-score/1 interface. Scorers use it, and so will connectors re-running a package, so both get the
 * same result from the same answers.
 *
 *   exports: memory, alloc(len: i32) -> i32, score(input, input_len, data, data_len) -> i64
 *   imports: none in protocol v1
 *
 * runScore runs in the calling thread; runIsolated (Node) runs it in a worker thread that is stopped
 * when it goes over the package's time limit.
 */
import { canonicalBytes, PacError } from '@pacport/core';

export const ABI = 'pac-score/1';
export const MAX_MEMORY_MIB = 64;
export const MAX_TIME_MS = 2000;
const PAGE = 65536;

/** Reads an unsigned LEB128 at bytes[pos]. @returns {[number, number]} value and next position */
function leb(bytes, pos) {
  let result = 0, shift = 0, b;
  do {
    if (pos >= bytes.length) throw new PacError('invalid_module', 'truncated');
    b = bytes[pos++];
    result += (b & 0x7f) * 2 ** shift;
    shift += 7;
  } while (b & 0x80);
  return [result, pos];
}

/** The module's own memory limits ({ initial, maximum } in pages), from its memory section. */
export function memoryLimits(bytes) {
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new PacError('invalid_module', 'not WebAssembly');
  let pos = 8;
  while (pos < bytes.length) {
    const id = bytes[pos++];
    let size;
    [size, pos] = leb(bytes, pos);
    if (id === 5) {
      let count, flags, initial, maximum;
      [count, pos] = leb(bytes, pos);
      if (count !== 1) throw new PacError('invalid_module', 'one memory required');
      [flags, pos] = leb(bytes, pos);
      [initial, pos] = leb(bytes, pos);
      if (flags & 1) [maximum, pos] = leb(bytes, pos);
      if (flags & ~1) throw new PacError('invalid_module', 'shared or 64-bit memory');
      return { initial, maximum };
    }
    pos += size;
  }
  throw new PacError('invalid_module', 'no memory');
}

/**
 * Compiles and checks a module: no imports, the pac-score/1 exports, and a declared memory maximum
 * within the limit. @param {Uint8Array} bytes @param {{ memory_mib?: number }} [limits]
 */
export function checkModule(bytes, limits = {}) {
  let mod;
  try { mod = new WebAssembly.Module(/** @type {BufferSource} */ (bytes)); } catch { throw new PacError('invalid_module', 'does not compile'); }
  if (WebAssembly.Module.imports(mod).length) throw new PacError('invalid_module', 'imports are not allowed');
  const exports = new Map(WebAssembly.Module.exports(mod).map((e) => [e.name, e.kind]));
  if (exports.get('memory') !== 'memory' || exports.get('alloc') !== 'function' || exports.get('score') !== 'function') throw new PacError('invalid_module', 'missing exports');
  const mem = memoryLimits(bytes);
  const maxPages = Math.min(limits.memory_mib ?? MAX_MEMORY_MIB, MAX_MEMORY_MIB) * 16;
  if (mem.maximum === undefined || mem.maximum > maxPages) throw new PacError('invalid_module', 'memory maximum missing or over the limit');
  return mod;
}

/** Checks a module's output against the items it scored. */
export function checkResult(r, items) {
  const ids = new Set(items.map((it) => it.id));
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  if (!r || !num(r.score) || !num(r.max_score) || r.score < 0 || r.max_score < 0 || r.score > r.max_score) throw new PacError('scoring_failed', 'score');
  if (!Array.isArray(r.item_results) || !r.item_results.every((x) => x && ids.has(x.id) && typeof x.correct === 'boolean')) throw new PacError('scoring_failed', 'item_results');
  return { score: r.score, max_score: r.max_score, item_results: r.item_results.map((x) => ({ id: x.id, correct: x.correct })) };
}

/**
 * Runs one scoring in a fresh instance. @param {WebAssembly.Module} mod
 * @param {{ answers: any[], items: any[] }} input @param {Uint8Array} data
 */
export function runScore(mod, input, data) {
  let r;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const { memory, alloc, score } = /** @type {any} */ (inst.exports);
    const put = (bytes) => {
      if (!bytes.length) return 0;
      const ptr = alloc(bytes.length) >>> 0;
      new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes); // memory.buffer is read after alloc, which may grow it
      return ptr;
    };
    const inBytes = canonicalBytes({ answers: input.answers, items: input.items });
    const ip = put(inBytes);
    const dp = put(data);
    const packed = BigInt.asUintN(64, BigInt(score(ip, inBytes.length, dp, data.length)));
    const ptr = Number(packed >> 32n), len = Number(packed & 0xffffffffn);
    if (!len || ptr + len > memory.buffer.byteLength) throw new Error('no result');
    r = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(memory.buffer, ptr, len)));
  } catch (e) {
    throw new PacError('scoring_failed', e instanceof Error ? e.message : 'trap');
  }
  return checkResult(r, input.items);
}

const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
parentPort.once('message', async () => {
  try {
    const { runScore } = await import(workerData.runner);
    const mod = new WebAssembly.Module(workerData.module);
    const t = performance.now();
    const result = runScore(mod, workerData.input, workerData.data);
    parentPort.postMessage({ result, ms: performance.now() - t });
  } catch (e) { parentPort.postMessage({ error: e.code || 'scoring_failed', detail: e.detail || e.message }); }
});
`;

/**
 * Node: runs one scoring in a worker thread. The worker is stopped once the package's time limit
 * (plus start-up time) has passed, and a scoring that took longer than the limit is rejected.
 * @param {Uint8Array} moduleBytes already checked with checkModule
 * @param {{ answers: any[], items: any[] }} input @param {Uint8Array} data @param {{ time_ms: number }} limits
 */
export async function runIsolated(moduleBytes, input, data, limits) {
  const { Worker } = await import('node:worker_threads');
  const timeMs = Math.min(limits.time_ms ?? MAX_TIME_MS, MAX_TIME_MS);
  const worker = new Worker(WORKER, { eval: true, workerData: { runner: import.meta.url, module: moduleBytes, input, data } });
  try {
    const out = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new PacError('scoring_failed', 'time limit')), timeMs + 3000);
      worker.once('message', (m) => { clearTimeout(timer); resolve(m); });
      worker.once('error', (e) => { clearTimeout(timer); reject(new PacError('scoring_failed', e.message)); });
      worker.once('online', () => worker.postMessage('go'));
    });
    if (out.error) throw new PacError(out.error, out.detail);
    if (out.ms > timeMs) throw new PacError('scoring_failed', 'time limit');
    return out.result;
  } finally {
    await worker.terminate();
  }
}
