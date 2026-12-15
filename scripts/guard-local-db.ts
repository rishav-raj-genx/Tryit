import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectId = 'tryit-foundation-test';
export const containerName = `supabase_db_${projectId}`;
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const configHash = 'ac5b76bf6e3b216f37b1b3ab8c4f4d8b1f94421d07090b82bb6d8407e50bed23';

export interface LocalTarget {
  readonly purpose: 'disposable-synthetic-test';
  readonly projectId: string;
  readonly root: string;
  readonly socket: string;
  readonly configHash: string;
  readonly token: string;
  readonly engineId: string;
  readonly containerId: string | null;
}

export interface GuardInput {
  readonly root: string;
  readonly cwd: string;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly args: readonly string[];
}

export function expectedSocket(input: GuardInput): string {
  if (input.platform === 'darwin') return join(homedir(), '.colima/tryit/docker.sock');
  if (input.platform === 'linux' && input.env['CI'] === 'true') return '/var/run/docker.sock';
  throw new Error('Only the dedicated macOS profile or disposable Linux CI is supported.');
}

export function validateFiles(input: GuardInput): string {
  if (input.args.length !== 0) throw new Error('Database commands accept no target or passthrough arguments.');
  if (realpathSync(input.cwd) !== realpathSync(input.root)) throw new Error('Run only from the Tryit checkout root.');
  for (const key of Object.keys(input.env)) {
    if (/^(SUPABASE_|PG|DATABASE_URL$|DOCKER_HOST$|DOCKER_CONTEXT$|DOCKER_CONFIG$|DOCKER_TLS|DOCKER_CERT)/.test(key) && input.env[key]) {
      throw new Error(`Inherited target variable is forbidden: ${key}`);
    }
  }
  const config = readFileSync(join(input.root, 'supabase/config.toml'), 'utf8');
  const hash = createHash('sha256').update(config).digest('hex');
  if (hash !== configHash) throw new Error('Local config differs from the reviewed disposable configuration.');
  for (const name of ['supabase/config.json', 'supabase/config.jsonc', 'supabase/.temp/project-ref', '.supabase/project-ref']) {
    if (existsSync(join(input.root, name))) throw new Error('Linked, branch or conflicting config is forbidden.');
  }
  const branch = join(input.root, 'supabase/.branches/_current_branch');
  if (existsSync(branch) && readFileSync(branch, 'utf8') !== 'main') throw new Error('Only the CLI local main branch is permitted.');
  for (const directory of [input.root, join(input.root, 'supabase')]) {
    for (const name of readdirSync(directory).filter((file) => /^\.env($|\.)/.test(file) && !file.endsWith('.example'))) {
      const content = readFileSync(join(directory, name), 'utf8');
      if (content.split(/\r?\n/).some((line) => line.trim() && !line.trim().startsWith('#') && !/^VITE_SUPABASE_(URL|PUBLISHABLE_KEY)=$/.test(line))) {
        throw new Error('Unexpected local env settings; foundation permits value-free public entries only.');
      }
    }
  }
  return expectedSocket(input);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateMarker(value: unknown, input: GuardInput, socket: string): LocalTarget {
  if (!isRecord(value) || value['purpose'] !== 'disposable-synthetic-test' || value['projectId'] !== projectId || value['root'] !== realpathSync(input.root) || value['socket'] !== socket || value['configHash'] !== configHash || typeof value['token'] !== 'string' || !/^[a-f0-9-]{36}$/.test(value['token']) || typeof value['engineId'] !== 'string' || !value['engineId'] || (value['containerId'] !== null && typeof value['containerId'] !== 'string')) {
    throw new Error('Missing or mismatched positive disposable-local identification.');
  }
  return { purpose: 'disposable-synthetic-test', projectId, root: realpathSync(input.root), socket, configHash, token: value['token'], engineId: value['engineId'], containerId: value['containerId'] };
}

export function guardInput(args: readonly string[] = []): GuardInput {
  return { root, cwd: process.cwd(), platform: process.platform, env: process.env, args };
}

export function readTarget(input: GuardInput): LocalTarget {
  const socket = validateFiles(input);
  const path = join(input.root, '.local/disposable.json');
  if (!existsSync(path)) throw new Error('Run pnpm db:prepare to positively identify this disposable target first.');
  return validateMarker(JSON.parse(readFileSync(path, 'utf8')) as unknown, input, socket);
}

export function saveTarget(target: LocalTarget): void {
  mkdirSync(join(target.root, '.local'), { recursive: true, mode: 0o700 });
  writeFileSync(join(target.root, '.local/disposable.json'), JSON.stringify(target, null, 2) + '\n', { mode: 0o600 });
}

export function newTarget(input: GuardInput, socket: string, engineId: string): LocalTarget {
  return { purpose: 'disposable-synthetic-test', projectId, root: realpathSync(input.root), socket, configHash, token: randomUUID(), engineId, containerId: null };
}

export function validateContainer(value: unknown, target: LocalTarget): string {
  if (!Array.isArray(value) || value.length !== 1 || !isRecord(value[0])) throw new Error('Expected exactly one disposable database container.');
  const container: Record<string, unknown> = value[0];
  const config = container['Config'];
  const host = container['HostConfig'];
  if (!isRecord(config) || !isRecord(host) || !isRecord(config['Labels']) || config['Labels']['com.supabase.cli.project'] !== projectId || container['Name'] !== `/${containerName}` || typeof container['Id'] !== 'string' || (target.containerId !== null && container['Id'] !== target.containerId)) {
    throw new Error('Container identity does not match the disposable target.');
  }
  if (typeof config['Image'] !== 'string' || !/^(public\.ecr\.aws\/supabase|ghcr\.io\/supabase|supabase)\/postgres:17\.12\.0\.006$/.test(config['Image'])) throw new Error('Unexpected database image version or publisher.');
  if (config['Labels']['com.supabase.cli.workdir'] !== target.root) throw new Error('Container belongs to another checkout.');
  const mounts = container['Mounts'];
  if (!Array.isArray(mounts) || !mounts.some((mount: unknown) => isRecord(mount) && mount['Type'] === 'volume' && mount['Name'] === containerName && mount['Destination'] === '/var/lib/postgresql/data')) throw new Error('Unexpected database storage mount.');
  const ports = host['PortBindings'];
  if (!isRecord(ports) || !Array.isArray(ports['5432/tcp']) || ports['5432/tcp'].length !== 1) throw new Error('Unexpected database port mapping.');
  const binding: unknown = ports['5432/tcp'][0];
  if (!isRecord(binding) || binding['HostPort'] !== '54322') throw new Error('Wrong disposable database port.');
  const network = container['NetworkSettings'];
  if (!isRecord(network) || !isRecord(network['Ports']) || !Array.isArray(network['Ports']['5432/tcp']) || network['Ports']['5432/tcp'].length !== 1) throw new Error('Missing live loopback binding.');
  const published: unknown = network['Ports']['5432/tcp'][0];
  if (!isRecord(published) || published['HostIp'] !== '127.0.0.1' || published['HostPort'] !== '54322') throw new Error('Database must publish on IPv4 loopback only.');
  return container['Id'];
}

export function assertFreshVolumes(names: readonly string[]): void {
  if (names.some((name) => name.startsWith('supabase_') && name.endsWith(`_${projectId}`))) {
    throw new Error('Existing project storage is unmarked; refuse to adopt or connect to it.');
  }
}
