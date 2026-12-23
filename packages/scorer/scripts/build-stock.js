// Builds the stock scoring module (modules/stock/stock.ts) with the pinned AssemblyScript compiler.
// The output is deterministic: CI rebuilds it and checks that it matches the committed stock.wasm.
//   node scripts/build-stock.js           write modules/stock/stock.wasm
//   node scripts/build-stock.js --check   fail if the committed file differs from a fresh build
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import asc from 'assemblyscript/asc';

const dir = fileURLToPath(new URL('../modules/stock/', import.meta.url));
// No imports (--use abort= removes the only one), a bump allocator, and a declared memory maximum
// (256 pages, 16 MiB) so a scorer can check the module's memory before running it.
const args = ['stock.ts', '--outFile', 'stock.wasm', '-O3', '--runtime', 'stub', '--use', 'abort=', '--maximumMemory', '256',
  '--initialMemory', '2', '--noAssert', '--baseDir', dir];
/** @type {Uint8Array | undefined} */
let out;
const { error, stderr } = await asc.main(args, {
  writeFile: (name, contents) => { if (name.endsWith('.wasm') && typeof contents !== 'string') out = contents; },
});
if (error || !out) { console.error(stderr.toString()); process.exit(1); }
if (process.argv.includes('--check')) {
  const committed = readFileSync(dir + 'stock.wasm');
  if (Buffer.compare(committed, Buffer.from(out)) !== 0) { console.error('stock.wasm does not match its source: run npm run build:stock'); process.exit(1); }
  console.log('stock.wasm matches its source');
} else {
  writeFileSync(dir + 'stock.wasm', out);
  console.log(`stock.wasm: ${out.length} bytes`);
}
