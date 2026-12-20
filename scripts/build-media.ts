import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { root } from './guard-local-db.ts';
export function buildMedia(): { readonly directory: string; readonly bytes: number; readonly wasmSha256: string } {
 const directory = join(root, '.local/media-bundle'); const marker = join(directory, 'tryit-generated.json');
 if (existsSync(directory)) {
  if (!existsSync(marker) || readFileSync(marker, 'utf8') !== '{"purpose":"tryit-generated-media-bundle"}\n') throw new Error('Refuse to replace an unmarked media bundle.');
  rmSync(directory, { recursive: true });
 }
 mkdirSync(directory, { recursive: true });writeFileSync(marker, '{"purpose":"tryit-generated-media-bundle"}\n');
 cpSync(join(root, 'supabase/functions'), join(directory, 'functions'), { recursive: true });
 cpSync(join(root,'src/features/reports/contracts.ts'),join(directory,'functions/_shared/report-contracts.ts'));
 cpSync(join(root,'src/lib/image-input.ts'),join(directory,'functions/_shared/image-input.ts'));
 const vendor = join(directory, 'functions/_shared/vendor');const photon = realpathSync(join(root, 'node_modules/@cf-wasm/photon'));const output = join(vendor, 'photon');mkdirSync(join(output, 'lib'), { recursive: true });
 for (const file of ['others.js', 'photon.js', 'lib/photon_rs.js', 'lib/photon_rs_bg.wasm']) {
  const body = readFileSync(join(photon, 'dist', file));writeFileSync(join(output, file), body);
 }
 const require = createRequire(join(photon, 'package.json'));const polyfill = require.resolve('@cf-wasm/internals/polyfills/image-data');mkdirSync(join(vendor, 'internals'), { recursive: true });
 const polyfillBytes = readFileSync(polyfill);writeFileSync(join(vendor, 'internals/image-data.js'), polyfillBytes);
 const moduleFile = join(output, 'photon.js');writeFileSync(moduleFile, readFileSync(moduleFile, 'utf8').replace('@cf-wasm/internals/polyfills/image-data', '../internals/image-data.js'));
 for (const name of ['image-codec.ts', 'runtime.ts']) {
  const file = join(directory, 'functions/_shared', name);writeFileSync(file, readFileSync(file, 'utf8').replace("'@cf-wasm/photon/others'", "'./vendor/photon/others.js'"));
 }
 writeFileSync(join(vendor, 'PHOTON-LICENSE.txt'), readFileSync(join(photon, 'LICENSE.md')));
 const internalsRoot = dirname(dirname(dirname(polyfill)));const internalsLicense = [join(internalsRoot, 'LICENSE'), join(internalsRoot, 'LICENSE.md')].find(file => existsSync(file));
 if (!internalsLicense) throw new Error('Missing transitive WASM runtime license.');cpSync(internalsLicense, join(vendor, 'INTERNALS-LICENSE.txt'));
 const wasmSha256 = createHash('sha256').update(readFileSync(join(output, 'lib/photon_rs_bg.wasm'))).digest('hex');
 const bytes = readdirSync(join(directory, 'functions'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).reduce((sum, entry) => sum + readFileSync(join(entry.parentPath, entry.name)).length, 0);
 const report = { directory, bytes, wasmSha256 };writeFileSync(join(directory, 'bundle.json'), JSON.stringify(report, null, 2));return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(JSON.stringify(buildMedia()) + '\n');
