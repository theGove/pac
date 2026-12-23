/** Node: loads every scoring package under a directory (one subdirectory per package). */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FILES, openPackage } from './package.js';

/**
 * @param {string} dir @param {(keyId: string, vendorId: string) => Uint8Array | undefined} vendorKey
 * @returns {Promise<{ packages: Map<string, any>, rejected: { dir: string, reason: string }[] }>}
 */
export async function loadPackages(dir, vendorKey) {
  const packages = new Map();
  const rejected = [];
  if (!existsSync(dir)) return { packages, rejected };
  for (const name of readdirSync(dir).sort()) {
    const d = join(dir, name);
    if (!statSync(d).isDirectory()) continue;
    try {
      const files = Object.fromEntries(FILES.map((f) => [f, new Uint8Array(readFileSync(join(d, f)))]));
      const pkg = await openPackage(files, vendorKey);
      packages.set(pkg.id, pkg);
    } catch (e) {
      rejected.push({ dir: name, reason: e.code ?? e.message });
    }
  }
  return { packages, rejected };
}
