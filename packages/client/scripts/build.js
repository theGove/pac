// Builds the client into dist/ with deterministic output, then writes the client release manifest
// (/.well-known/pac/client-release.json) and, when OPERATOR_KEY_FILE is set, its detached signature.
// Environment: OPERATOR_API (required), PUBLISHER_KEYS (comma-separated base64url), STEWARD_KEY, REGISTRY_ORIGIN,
// WITNESSES (name=base64url,...), WITNESS_QUORUM (default 2 with three or more witnesses, else 1), SOURCE_COMMIT,
// SOURCE_DATE_EPOCH, OPERATOR_KEY_FILE, OUT_DIR.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, fromB64u, keyId, publicKeyFor, sha256, signBytes, toHex, utf8 } from '@pacport/core';

const here = fileURLToPath(new URL('..', import.meta.url));
const out = process.env.OUT_DIR ?? join(here, 'dist');
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const config = {
  operatorApi: process.env.OPERATOR_API ?? 'http://localhost:8788',
  publisherKeys: (process.env.PUBLISHER_KEYS ?? '').split(',').filter(Boolean),
  stewardKey: process.env.STEWARD_KEY ?? '',
  registryOrigin: process.env.REGISTRY_ORIGIN ?? '',
  witnesses: process.env.WITNESSES ?? '',
  witnessQuorum: Number(process.env.WITNESS_QUORUM ?? 0),
  version: pkg.version,
};
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, '.well-known', 'pac'), { recursive: true });
await build({
  entryPoints: [join(here, 'src', 'app.js')],
  bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none', charset: 'utf8',
  loader: { '.txt': 'text' },
  define: { __PAC_CONFIG__: JSON.stringify(config) },
  outfile: join(out, 'app.js'),
});
for (const f of ['index.html', 'styles.css', 'theme.css']) copyFileSync(join(here, 'src', f), join(out, f));

const files = [];
const walk = (d) => readdirSync(d).sort().flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
for (const f of walk(out)) files.push({ path: '/' + relative(out, f).split(sep).join('/'), sha256: toHex(await sha256(readFileSync(f))) });
const epoch = Number(process.env.SOURCE_DATE_EPOCH ?? 0);
const manifest = {
  format: 'pac-client-release/1',
  version: pkg.version,
  released: epoch ? new Date(epoch * 1000).toISOString().slice(0, 10) : '1970-01-01',
  source: { repository: 'https://github.com/theGove/pac', commit: process.env.SOURCE_COMMIT ?? 'unknown' },
  files,
};
const bytes = utf8(canonicalJson(manifest));
writeFileSync(join(out, '.well-known', 'pac', 'client-release.json'), bytes);
if (process.env.OPERATOR_KEY_FILE) {
  const secret = fromB64u(JSON.parse(readFileSync(process.env.OPERATOR_KEY_FILE, 'utf8')).secret);
  writeFileSync(join(out, '.well-known', 'pac', 'client-release.json.sig'), canonicalJson({ key_id: await keyId(publicKeyFor(secret)), signature: signBytes(bytes, secret) }));
}
console.log(`client ${pkg.version} built: ${files.length} files, manifest sha256 ${toHex(await sha256(bytes))}`);
