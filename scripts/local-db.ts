import { randomUUID } from 'node:crypto';
import { assertCompleteTap } from './sql-test-results.ts';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { migrateStorage } from './media-storage.ts';
import { runProjectChecks } from './project-db-checks.ts';
import { runIdentityChecks } from './identity-db-checks.ts';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertFreshVolumes, containerName, guardInput, newTarget, readTarget, root, saveTarget, validateContainer, validateFiles, type LocalTarget } from './guard-local-db.ts';

function runtimeEnv(target: LocalTarget): NodeJS.ProcessEnv {
  const directory = join(root, '.local/docker');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, 'config.json'), JSON.stringify({ auths: {} }), { mode: 0o600 });
  return { ...process.env, DOCKER_HOST: `unix://${target.socket}`, DOCKER_CONFIG: directory };
}

function docker(target: LocalTarget, args: readonly string[], input?: string): string {
  return execFileSync('docker', ['--host', `unix://${target.socket}`, ...args], { encoding: 'utf8', env: runtimeEnv(target), ...(input === undefined ? {} : { input }), stdio: ['pipe', 'pipe', 'pipe'], timeout: 30_000 });
}

function cli(target: LocalTarget, args: readonly string[]): string {
  return execFileSync(join(root, 'node_modules/.bin/supabase'), [...args], { cwd: root, encoding: 'utf8', env: runtimeEnv(target), stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, timeout: 300_000 });
}

function sql(target: LocalTarget, text: string, operator: 'postgres' | 'supabase_admin' = 'postgres'): string {
  return docker(target, ['exec', '-i', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', operator, '-d', 'postgres', '-At'], text);
}

function applyFoundation(target: LocalTarget): void {
  sql(target, readFileSync(join(root, 'supabase/migrations/202612150001_foundation.sql'), 'utf8'));
  if (sql(target, "select to_regclass('private.accounts') is null;").trim() !== 't') throw new Error('Foundation bootstrap must precede application migrations.');
  cli(target, ['migration', 'repair', '--status', 'applied', '202612150001']);
}

const authImage = 'public.ecr.aws/supabase/gotrue:v2.199.0@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f';

function migrateAuth(target: LocalTarget): void {
  const envFile = join(root, '.local/auth-migrate.env');
  writeFileSync(envFile, [
    'GOTRUE_DB_DRIVER=postgres',
    'GOTRUE_DB_DATABASE_URL=postgres://supabase_auth_admin:postgres@127.0.0.1:5432/postgres',
    `GOTRUE_JWT_SECRET=${randomUUID()}${randomUUID()}`,
    'GOTRUE_SITE_URL=http://127.0.0.1:5173',
    'API_EXTERNAL_URL=http://127.0.0.1:54321',
  ].join('\n') + '\n', { mode: 0o600 });
  try {
    docker(target, ['run', '--rm', '--memory', '256m', '--cpus', '1', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--network', `container:${target.containerId ?? containerName}`, '--env-file', envFile, authImage, 'auth', 'migrate']);
  } finally { rmSync(envFile, { force: true }); }
}

function assertFreshStorage(target: LocalTarget): void {
  const volumes = docker(target, ['volume', 'ls', '--format', '{{.Name}}']).trim().split('\n').filter(Boolean);
  assertFreshVolumes(volumes);
}

function ensureNetwork(target: LocalTarget): void {
  const name = 'supabase_network_tryit-foundation-test';
  const existing = docker(target, ['network', 'ls', '--filter', `name=^${name}$`, '--format', '{{.ID}}']).trim();
  if (!existing) docker(target, ['network', 'create', '--driver', 'bridge', '--label', 'com.supabase.cli.project=tryit-foundation-test', '--opt', 'com.docker.network.bridge.host_binding_ipv4=127.0.0.1', name]);
  const binding = docker(target, ['network', 'inspect', name, '--format', '{{index .Options "com.docker.network.bridge.host_binding_ipv4"}}']).trim();
  const label = docker(target, ['network', 'inspect', name, '--format', '{{index .Labels "com.supabase.cli.project"}}']).trim();
  if (binding !== '127.0.0.1' || label !== 'tryit-foundation-test') throw new Error('Refuse an unmarked or non-loopback network.');
}

function inspect(target: LocalTarget): LocalTarget {
  const id = docker(target, ['info', '--format', '{{.ID}}']).trim();
  if (id !== target.engineId) throw new Error('Docker engine changed; refuse database access.');
  const containerId = validateContainer(JSON.parse(docker(target, ['inspect', containerName])) as unknown, target);
  return { ...target, containerId };
}

function assertSentinel(target: LocalTarget): void {
  const marker = sql(target, "select shobj_description(oid, 'pg_database') from pg_database where datname = current_database();").trim();
  if (marker !== `tryit-disposable:${target.token}`) throw new Error('Database sentinel missing; refuse reset.');
}

function bind(target: LocalTarget): LocalTarget {
  const bound = inspect({ ...target, containerId: null });
  sql(bound, `comment on database postgres is 'tryit-disposable:${bound.token}';`);
  saveTarget(bound);
  return bound;
}

function generate(target: LocalTarget): string {
  const output = cli(target, ['gen', 'types', '--lang', 'typescript', '--schema', 'public']);
  return output.split(/\r?\n/).map((line) => line.trimEnd()).join('\n').trim() + '\n';
}

const [command, ...args] = process.argv.slice(2);
const input = guardInput(args);
let locked = false;
let lock: number | undefined;
try {
  if (!command || !['prepare', 'start', 'types', 'test', 'recover'].includes(command)) throw new Error('Unknown database command.');
  const socket = validateFiles(input);
  mkdirSync(join(root, '.local'), { recursive: true, mode: 0o700 });
  lock = openSync(join(root, '.local/db.lock'), 'wx');
  locked = true;
  if (command === 'prepare') {
    if (existsSync(join(root, '.local/disposable.json'))) {
      readTarget(input);
      process.stdout.write('Disposable target already identified.\n');
    } else {
      const probe = newTarget(input, socket, 'pending');
      const name = docker(probe, ['info', '--format', '{{.Name}}']).trim();
      if (input.platform === 'darwin' && name !== 'colima-tryit') throw new Error('Refuse a socket that does not belong to the dedicated Tryit engine.');
      const engineId = docker(probe, ['info', '--format', '{{.ID}}']).trim();
      const existing = docker(probe, ['ps', '-aq', '--filter', `name=^/${containerName}$`]).trim();
      if (existing) throw new Error('An unmarked database already exists; refuse to adopt it.');
      assertFreshStorage(probe);
      saveTarget(newTarget(input, socket, engineId));
      process.stdout.write('Identified a disposable synthetic-only target; no database connection attempted.\n');
    }
  } else {
    let target = readTarget(input);
    if (command === 'recover') {
      const pending: unknown = JSON.parse(readFileSync(join(root, '.local/reset-pending.json'), 'utf8'));
      if (typeof pending !== 'object' || pending === null || !('token' in pending) || pending.token !== target.token || !('containerId' in pending) || pending.containerId !== target.containerId || !('engineId' in pending) || pending.engineId !== target.engineId) throw new Error('No matching interrupted-reset receipt.');
      const current = inspect({ ...target, containerId: null });
      const empty = sql(current, "select (select count(*) from auth.users) + (select count(*) from information_schema.tables where table_schema in ('public', 'private')) + (select count(*) from supabase_migrations.schema_migrations where version <> '202612150001');").trim();
      if (empty !== '0') throw new Error('Recovery requires an empty foundation with no accounts or application tables.');
      bind(current);
      rmSync(join(root, '.local/reset-pending.json'));
      process.stdout.write('Reidentified empty foundation after its recorded interrupted reset; no data reset performed.\n');
    } else if (command === 'start' && target.containerId === null) {
      if (docker(target, ['info', '--format', '{{.ID}}']).trim() !== target.engineId) throw new Error('Docker engine changed.');
      if (docker(target, ['ps', '-aq', '--filter', `name=^/${containerName}$`]).trim()) throw new Error('Refuse to adopt an existing database.');
      assertFreshStorage(target);
      ensureNetwork(target);
      cli(target, ['db', 'start']);
      target = bind(target);
      applyFoundation(target);
      process.stdout.write('Disposable database started and identified.\n');
    } else {
      target = inspect(target);
      assertSentinel(target);
      if (command === 'start') process.stdout.write('Disposable database identity verified.\n');
      else if (command === 'types') writeFileSync(join(root, 'src/lib/database.types.ts'), generate(target));
      else if (command === 'test') {
        writeFileSync(join(root, '.local/reset-pending.json'), JSON.stringify({ token: target.token, containerId: target.containerId, engineId: target.engineId }), { mode: 0o600 });
        cli(target, ['db', 'reset', '--no-seed', '--version', '202612150001']);
        target = bind(target);
        applyFoundation(target);
        rmSync(join(root, '.local/reset-pending.json'));
        migrateAuth(target);
        await migrateStorage({ root, docker: (args, input) => docker(target, args, input), sql: (text) => sql(target, text) });
        cli(target, ['migration', 'up', '--local']);
        for (const file of ['foundation.test.sql', 'identity.test.sql', 'profiles.test.sql', 'lifecycle.test.sql', 'identity-closeout.test.sql', 'projects.test.sql', 'screenshots.test.sql', 'discovery.test.sql', 'discovery-scale.test.sql', 'repositories.test.sql', 'repository-projects.test.sql', 'engagement.test.sql', 'comments.test.sql', 'notifications.test.sql', 'community.test.sql', 'reports.test.sql', 'moderation.test.sql', 'closure.test.sql', 'rankings.test.sql', 'recognition.test.sql', 'ranking-fairness.test.sql', 'ranking-performance.sql', 'moderation-rankings.test.sql', 'operating-controls.test.sql']) {
          const tap = sql(target, readFileSync(join(root, 'supabase/tests', file), 'utf8'), ['identity.test.sql', 'ranking-fairness.test.sql'].includes(file) ? 'supabase_admin' : 'postgres');
          process.stdout.write(tap);
          assertCompleteTap(tap);
        }
        const { runRankingOracleChecks } = await import('./ranking-oracle-checks.ts');
        runRankingOracleChecks({ sql: (text) => sql(target, text) });
        const execute = promisify(execFile);
        const { runOperatingChecks } = await import('./operating-db-checks.ts');
        await runOperatingChecks({ sql: (text) => sql(target, text), parallelSql: async (text) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text], { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
          return result.stdout;
        }, untrustedSql: async (text) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', '-e', 'PGPASSWORD=postgres', containerName, 'psql', '-h', '127.0.0.1', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'authenticator', '-d', 'postgres', '-At', '-c', text], { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
          return result.stdout;
        } });
        await runIdentityChecks({ root, image: authImage,
          logs: async (name) => {
            const result = await execute('docker', ['--host', `unix://${target.socket}`, 'logs', name], { encoding: 'utf8', env: runtimeEnv(target), timeout: 10_000 });
            return result.stdout + result.stderr;
          },
          docker: (args) => docker(target, args), sql: (text) => sql(target, text),
          parallelSql: async (text) => {
            const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text],
              { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
            return result.stdout;
          },
        });
        await runProjectChecks({ sql: (text) => sql(target, text), parallelSql: async (text) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text],
            { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
          return result.stdout;
        } });
        const { runEngagementChecks } = await import('./engagement-db-checks.ts');
        await runEngagementChecks({ sql: (text) => sql(target, text), parallelSql: async (text) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text], { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
          return result.stdout;
        } });
        const { runCommentChecks } = await import('./comments-db-checks.ts');
        await runCommentChecks({ sql: (text) => sql(target, text), parallelSql: async (text) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text], { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
          return result.stdout;
        } });
        const { runReportChecks } = await import('./report-db-checks.ts');
        await runReportChecks({ sql: (text) => sql(target, text), parallelSql: async (text) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text], { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
          return result.stdout;
        } });
        const { runModerationChecks } = await import('./moderation-db-checks.ts');
        await runModerationChecks({ sql: (text) => sql(target, text), parallelSql: async (text) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text], { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
          return result.stdout;
        } });
        const { runPrivacyChecks } = await import('./privacy-db-checks.ts');
        await runPrivacyChecks({ sql: (text) => sql(target, text), parallelSql: async (text) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text], { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
          return result.stdout;
        } });
        const { runRepositoryChecks } = await import('./repository-db-checks.ts');
        await runRepositoryChecks({ root, docker: (args, input) => docker(target, args, input), sql: (text) => sql(target, text),
          parallelSql: async (text) => {
            const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text], { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });
            return result.stdout;
          }, logs: async (name) => {
            const result = await execute('docker', ['--host', `unix://${target.socket}`, 'logs', name], { encoding: 'utf8', env: runtimeEnv(target), timeout: 10_000 }); return result.stdout + result.stderr;
          } });
        const { runMediaChecks } = await import('./media-db-checks.ts');
        await runMediaChecks({ root, logs: async (name) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'logs', name], { encoding: 'utf8', env: runtimeEnv(target), timeout: 10_000 });return result.stdout + result.stderr;
        }, docker: (args, input) => docker(target, args, input), sql: (text) => sql(target, text), parallelSql: async (text) => {
          const result = await execute('docker', ['--host', `unix://${target.socket}`, 'exec', containerName, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-c', text],
            { encoding: 'utf8', env: runtimeEnv(target), timeout: 30_000 });return result.stdout;
        } });
        if (generate(target) !== readFileSync(join(root, 'src/lib/database.types.ts'), 'utf8')) throw new Error('Generated database types drifted; run pnpm db:types and review.');
        if (sql(target, "select string_agg(table_name||':'||table_type,',' order by table_name) from information_schema.tables where table_schema='public';").trim() !== 'profiles:BASE TABLE,project_listings:VIEW,project_screenshots:VIEW') throw new Error('Test fixture escaped rollback.');
        if (sql(target, 'select (select count(*) from private.projects)+(select count(*) from private.project_requests);').trim() !== '0') throw new Error('Project fixture escaped cleanup.');
        if(sql(target,'select (select count(*) from private.action_notices)+(select count(*) from private.action_reviews)+(select count(*) from private.retention_holds)+(select count(*) from private.moderation_events)+(select count(*) from private.moderation_restrictions)+(select count(*) from private.report_cases)+(select count(*) from private.report_receipts)+(select count(*) from private.repository_jobs);').trim()!=='0')throw new Error('Safety/review/repository fixture escaped cleanup.');
        if(sql(target,"select (select count(*) from private.operating_events)=0 and (select count(*) from private.operating_controls where singleton and not participation_paused and revision=0)=1;").trim()!=='t')throw new Error('Operating fixture escaped cleanup.');
        process.stdout.write('Migration replay, negative access fixture, rollback and generated-type parity passed.\n');
      } else throw new Error('Unknown database command.');
    }
  }
} catch (error: unknown) {
  if (error instanceof Error && 'stderr' in error && typeof error.stderr === 'string') {
    const text = error.stderr + (('stdout' in error && typeof error.stdout === 'string') ? error.stdout : '');
    const sanitized = text.replace(/postgres(?:ql)?:\/\/[^\s]+/g, '[database URL redacted]').replace(/eyJ[A-Za-z0-9_.-]+/g, '[token redacted]');
    writeFileSync(join(root, '.local/runtime-error.log'), sanitized, { mode: 0o600 });
  }
  const message = error instanceof Error && !('status' in error) ? error.message : 'Local runtime command failed; inspect the dedicated engine/service health without printing credentials.';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
} finally {
  if (lock !== undefined) closeSync(lock);
  if (locked) rmSync(join(root, '.local/db.lock'));
}
