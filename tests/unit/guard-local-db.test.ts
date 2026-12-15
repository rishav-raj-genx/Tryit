import { mkdtempSync, cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { assertFreshVolumes, configHash, newTarget, readTarget, root, validateContainer, validateFiles, validateMarker, type GuardInput } from '../../scripts/guard-local-db.ts';

const directories: string[] = [];
function fixture(): GuardInput {
  const directory = mkdtempSync(join(tmpdir(), 'tryit-guard-'));
  directories.push(directory);
  mkdirSync(join(directory, 'supabase'));
  cpSync(join(root, 'supabase/config.toml'), join(directory, 'supabase/config.toml'));
  return { root: directory, cwd: directory, platform: 'linux', env: { CI: 'true' }, args: [] };
}
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true }); });

describe('disposable-local preconnection guard', () => {
  it.each(['--remote', '--remote=postgres://127.0.0.1/real', '--linked', '--stack=other', '--workdir=/other', '--yes'])('rejects target argument %s before any runtime call', (arg: string) => {
    const input = fixture(); const connect = vi.fn();
    expect(() => { readTarget({ ...input, args: [arg] }); connect(); }).toThrow();
    expect(connect).not.toHaveBeenCalled();
  });
  it.each(['SUPABASE_ACCESS_TOKEN', 'SUPABASE_STACK', 'SUPABASE_DB_PORT', 'DATABASE_URL', 'PGHOST', 'DOCKER_HOST', 'DOCKER_CONTEXT'])('rejects poisoned %s before any runtime call', (key: string) => {
    const input = fixture(); const connect = vi.fn();
    expect(() => { readTarget({ ...input, env: { CI: 'true', [key]: 'poison' } }); connect(); }).toThrow();
    expect(connect).not.toHaveBeenCalled();
  });
  it('rejects absent positive marker before any runtime call', () => {
    const connect = vi.fn();
    expect(() => { readTarget(fixture()); connect(); }).toThrow('positively identify');
    expect(connect).not.toHaveBeenCalled();
  });
  it('accepts the exact reviewed local config and marker', () => {
    const input = fixture(); const socket = validateFiles(input);
    const marker = newTarget(input, socket, 'synthetic-engine');
    expect(validateMarker(marker, input, socket)).toEqual(marker);
    expect(marker.configHash).toBe(configHash);
  });
  it.each(['root', 'socket', 'projectId', 'configHash', 'purpose', 'token', 'engineId'])('rejects mismatched marker %s', (key: string) => {
    const input = fixture(); const socket = validateFiles(input);
    expect(() => validateMarker({ ...newTarget(input, socket, 'engine'), [key]: '' }, input, socket)).toThrow();
  });
  it.each(['supabase/.temp/project-ref', 'supabase/config.jsonc', 'supabase/.branches/_current_branch'])('rejects linked/conflicting file %s', (file: string) => {
    const input = fixture(); const path = join(input.root, file); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, 'untrusted');
    expect(() => validateFiles(input)).toThrow();
  });
  it('rejects changed config, foreign cwd and unsupported host', () => {
    const input = fixture();
    expect(() => validateFiles({ ...input, cwd: root })).toThrow();
    expect(() => validateFiles({ ...input, platform: 'win32' })).toThrow();
    const path = join(input.root, 'supabase/config.toml'); writeFileSync(path, readFileSync(path, 'utf8') + '\n[remotes.production]\n');
    expect(() => validateFiles(input)).toThrow();
  });
  it('rejects env-file configuration before any runtime call', () => {
    const input = fixture(); writeFileSync(join(input.root, '.env.local'), 'SUPABASE_STACK=another');
    expect(() => readTarget(input)).toThrow('Unexpected local env');
  });
  it('rejects another container or changed binding', () => {
    const input = fixture(); const target = { ...newTarget(input, validateFiles(input), 'engine'), containerId: 'id' };
    const container = { Mounts: [{ Type: 'volume', Name: 'supabase_db_tryit-foundation-test', Destination: '/var/lib/postgresql/data' }], NetworkSettings: { Ports: { '5432/tcp': [{ HostPort: '54322', HostIp: '127.0.0.1' }] } }, Id: 'id', Name: '/supabase_db_tryit-foundation-test', Config: { Image: 'public.ecr.aws/supabase/postgres:17.12.0.006', Labels: { 'com.supabase.cli.project': 'tryit-foundation-test', 'com.supabase.cli.workdir': target.root } }, HostConfig: { PortBindings: { '5432/tcp': [{ HostPort: '54322', HostIp: '127.0.0.1' }] } } };
    expect(validateContainer([container], target)).toBe('id');
    expect(() => validateContainer([{ ...container, Mounts: [] }], target)).toThrow();
    expect(() => validateContainer([{ ...container, Config: { ...container.Config, Labels: { ...container.Config.Labels, 'com.supabase.cli.workdir': '/other' } } }], target)).toThrow();
    expect(() => validateContainer([{ ...container, Config: { ...container.Config, Image: 'unreviewed/postgres:latest' } }], target)).toThrow();
    expect(() => validateContainer([{ ...container, NetworkSettings: { Ports: { '5432/tcp': [{ HostPort: '54322', HostIp: '0.0.0.0' }] } } }], target)).toThrow();
    expect(() => validateContainer([{ ...container, Id: 'other' }], target)).toThrow();
    expect(() => validateContainer([{ ...container, Name: '/supabase_db_other' }], target)).toThrow();
    expect(() => validateContainer([{ ...container, HostConfig: { PortBindings: {} } }], target)).toThrow();
  });
});

it('accepts fresh storage and refuses orphaned project volumes', () => {
  expect(() => { assertFreshVolumes([]); }).not.toThrow();
  expect(() => { assertFreshVolumes(['unrelated-volume']); }).not.toThrow();
  expect(() => { assertFreshVolumes(['supabase_db_tryit-foundation-test']); }).toThrow();
  expect(() => { assertFreshVolumes(['supabase_storage_tryit-foundation-test']); }).toThrow();
});
