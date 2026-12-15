import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { root, newTarget, expectedSocket } from '../../scripts/guard-local-db.ts';

const directories: string[] = [];
function run(args: readonly string[], extra: Readonly<Record<string, string>> = {}, receipt?: 'valid' | 'mismatched'): { readonly status: number | null; readonly attempted: boolean } {
  const directory = mkdtempSync(join(tmpdir(), 'tryit-guard-process-'));
  directories.push(directory);
  mkdirSync(join(directory, 'scripts')); mkdirSync(join(directory, 'supabase')); mkdirSync(join(directory, 'bin'));
  for (const file of ['guard-local-db.ts', 'local-db.ts', 'sql-test-results.ts', 'identity-db-checks.ts', 'project-db-checks.ts', 'media-storage.ts']) cpSync(join(root, 'scripts', file), join(directory, 'scripts', file));
  cpSync(join(root, 'supabase/config.toml'), join(directory, 'supabase/config.toml'));
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
  const probe = join(directory, 'runtime-attempt');
  writeFileSync(join(directory, 'bin/docker'), '#!/bin/sh\nprintf "attempt\\n" >> "$TRYIT_GUARD_PROBE_FILE"\nexit 99\n', { mode: 0o700 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(SUPABASE_|PG|DATABASE_URL$|DOCKER_)/.test(key)));
  if (receipt) {
    mkdirSync(join(directory, '.local'));
    const input = { root: directory, cwd: directory, platform: process.platform, env: { CI: 'true' }, args: [] };
    const marker = { ...newTarget(input, expectedSocket(input), 'synthetic-engine'), containerId: 'synthetic-container' };
    writeFileSync(join(directory, '.local/disposable.json'), JSON.stringify(marker));
    writeFileSync(join(directory, '.local/reset-pending.json'), JSON.stringify({ ...marker, token: receipt === 'valid' ? marker.token : 'mismatch' }));
  }
  const result = spawnSync(process.execPath, [join(directory, 'scripts/local-db.ts'), ...args], { cwd: directory, env: { ...env, ...extra, CI: 'true', PATH: `${join(directory, 'bin')}:${process.env['PATH'] ?? ''}`, TRYIT_GUARD_PROBE_FILE: probe }, encoding: 'utf8', timeout: 10_000 });
  return { status: result.status, attempted: existsSync(probe) };
}
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true }); });

it.each([['test'], ['test', '--remote'], ['test', '--linked'], ['test', '--db-url=postgres://127.0.0.1/real'], ['test', '--stack=other'], ['unknown-command']])('executable guard denies %j before even invoking runtime', (...args: string[]) => {
  const result = run(args);
  expect(result.status).toBe(1); expect(result.attempted).toBe(false);
});
it('executable guard rejects inherited target before invoking runtime', () => {
  expect(run(['prepare'], { SUPABASE_STACK: 'other' })).toEqual({ status: 1, attempted: false });
});
it('runtime probe is a positive control for valid prepare, never a real Docker command', () => {
  expect(run(['prepare'])).toEqual({ status: 1, attempted: true });
});

it('recovery refuses mismatched reset receipt before runtime access', () => {
  expect(run(['recover'], {}, 'mismatched')).toEqual({ status: 1, attempted: false });
});
it('matching recovery receipt reaches only the fake runtime probe', () => {
  expect(run(['recover'], {}, 'valid')).toEqual({ status: 1, attempted: true });
});
