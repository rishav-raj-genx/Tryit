import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { containsPrivateMaterial } from './artifact-policy.ts';

if (existsSync('dist/tryit-fixture-build.txt')) throw new Error('Synthetic browser fixture build is not a release artifact. Rebuild without e2e mode.');
const candidates = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const output = readdirSync('dist', { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
const failures: string[] = [];
for (const file of [...candidates, ...output]) {
  if (containsPrivateMaterial(readFileSync(file, 'utf8'))) failures.push(file);
}
if (failures.length) throw new Error(`Private-material signature found in: ${failures.join(', ')}`);
process.stdout.write(`Artifact/private-material signature scan passed (${String(candidates.length)} candidate files, ${String(output.length)} output files).\n`);
