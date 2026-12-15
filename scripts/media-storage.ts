import { randomBytes } from 'node:crypto';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
export const storageImage = 'public.ecr.aws/supabase/storage-api:v1.106.5@sha256:6005c958bc82c9eb207247eb3075bb2d31dc0995da23494f884cb90f7b7d85b9';
export const edgeImage = 'public.ecr.aws/supabase/edge-runtime:v1.81.0@sha256:983aae7961cf5bded37453013831f4764cd00c91c3cde2eb330b8287fa6f7cc3';
export interface MediaRuntimeOptions {
 readonly root: string;
 readonly docker: (args: readonly string[], input?: string) => string;
 readonly sql: (query: string) => string;
 readonly logs: (name: string) => Promise<string>;
 readonly parallelSql: (query: string) => Promise<string>;
}
export function storageEnvironment(secret: string): Readonly<Record<string, string>> {
 return {
  SERVER_HOST: '0.0.0.0', SERVER_PORT: '5000', AUTH_JWT_SECRET: secret, AUTH_JWT_ALGORITHM: 'HS256',
  DATABASE_URL: 'postgres://supabase_storage_admin:postgres@supabase_db_tryit-foundation-test:5432/postgres', DATABASE_SEARCH_PATH: 'storage',
  DB_INSTALL_ROLES: 'false', STORAGE_BACKEND: 'file', FILE_STORAGE_BACKEND_PATH: '/var/lib/storage', TENANT_ID: 'tryit-local', REGION: 'local', GLOBAL_S3_BUCKET: 'tryit-local',
  UPLOAD_FILE_SIZE_LIMIT: '180000', IMAGE_TRANSFORMATION_ENABLED: 'false', DATABASE_MAX_CONNECTIONS: '4', RESPONSE_S_MAXAGE: '0', RESPONSE_STALE_WHILE_REVALIDATE: '0', RESPONSE_STALE_IF_ERROR: '0',
 };
}
export async function migrateStorage(options: Pick<MediaRuntimeOptions, 'root' | 'docker' | 'sql'>): Promise<void> {
 const envFile = join(options.root, '.local/media-migrate.env'); const name = 'tryit-storage-migrate'; let started = false;
 writeFileSync(envFile, Object.entries(storageEnvironment(randomBytes(32).toString('hex'))).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600 });
 try {
  options.docker(['run', '-d', '--name', name, '--memory', '256m', '--cpus', '1', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--network', 'supabase_network_tryit-foundation-test', '--tmpfs', '/var/lib/storage:rw,size=32m', '--env-file', envFile, storageImage]); started = true;
  const deadline = Date.now() + 30_000; let ready = false;
  while (Date.now() < deadline) {
   if (options.docker(['inspect', '--format', '{{.State.Running}}', name]).trim() !== 'true') throw new Error('Pinned Storage migration service stopped.');
   try { options.docker(['exec', name, 'node', '-e', "fetch('http://127.0.0.1:5000/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]); ready = true; break; }
   catch { await setTimeout(150); }
  }
  if (!ready || options.sql("select to_regclass('storage.objects') is not null;").trim() !== 't') throw new Error('Pinned Storage migrations did not complete.');
  process.stdout.write('Pinned native Storage migrations/health passed; no published bucket or fixture objects.\n');
 } finally { try { if (started) options.docker(['rm', '-f', name]); } finally { rmSync(envFile, { force: true }); } }
}
