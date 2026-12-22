/**
 * The steward's registry, read through the operator's mirror and checked against the steward key
 * built into this release. Used for publisher keys (book manifests) and vendor keys (assessment
 * scores shown to the student). With a log, the last checkpoint accepted is kept on this device and
 * a log that does not extend it is refused.
 */
import { fromB64u } from '@pacport/core';
import { openRegistry } from '@pacport/registry';
import { openLog, parseWitnesses } from '@pacport/registry/log';
import { api } from './api.js';
import { CONFIG } from './config.js';

const CHECKPOINT = 'pac.registry.checkpoint';
let cached;

/** @returns {Promise<any>} a registry view, or null when this release has no steward key or the registry is unreachable */
export function registry() {
  if (!CONFIG.stewardKey) return Promise.resolve(null);
  cached ??= load().catch((e) => { cached = undefined; console.error('pac: registry', e?.code ?? e?.message); return null; });
  return cached;
}

async function load() {
  const stewardPub = fromB64u(CONFIG.stewardKey);
  if (!CONFIG.registryOrigin) return openRegistry(await api.registry(), stewardPub);
  let previous;
  try { previous = JSON.parse(localStorage.getItem(CHECKPOINT) ?? 'null') ?? undefined; } catch { previous = undefined; }
  const { view, checkpoint } = await openLog({ fetchFile: api.registryFile, origin: CONFIG.registryOrigin, stewardPub, previous,
    witnesses: parseWitnesses(CONFIG.witnesses), quorum: CONFIG.witnessQuorum || undefined });
  try { localStorage.setItem(CHECKPOINT, JSON.stringify(checkpoint)); } catch { /* storage full or blocked: keep going */ }
  return view;
}

/** Publisher keys: those built into the release, plus every publisher key the registry lists as valid today. */
export async function publisherKeys() {
  const built = CONFIG.publisherKeys.map(fromB64u);
  const reg = await registry();
  return reg ? [...built, ...reg.publisherKeys(new Date().toISOString().slice(0, 10))] : built;
}
