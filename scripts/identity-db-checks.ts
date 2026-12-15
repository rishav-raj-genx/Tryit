import { createHash, createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

interface IdentityChecks {
  readonly root: string;
  readonly image: string;
  readonly docker: (args: readonly string[]) => string;
  readonly logs: (name: string) => Promise<string>;
  readonly sql: (text: string) => string;
  readonly parallelSql: (text: string) => Promise<string>;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const userId = '00000000-0000-4000-8000-000000009001';
const sessionId = '20000000-0000-4000-8000-000000009001';
const githubId = '900000000009001';

export async function runIdentityChecks(options: IdentityChecks): Promise<void> {
  if (options.sql('select (select count(*) from auth.users) + (select count(*) from private.accounts) + (select count(*) from public.profiles);').trim() !== '0') {
    throw new Error('Identity integration checks require an empty disposable database.');
  }
  const claims = { sub: userId, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600,
    session_id: sessionId, aal: 'aal1', amr: [{ method: 'oauth', timestamp: Math.floor(Date.now() / 1000) }],
    app_metadata: { provider: 'github', providers: ['github'] } };
  const secret = randomUUID() + randomUUID();
  const signingInput = [Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'), Buffer.from(JSON.stringify(claims)).toString('base64url')].join('.');
  const token = `${signingInput}.${createHmac('sha256', secret).update(signingInput).digest('base64url')}`;
  const envFile = join(options.root, '.local/auth-check.env');
  const name = `tryit-auth-check-${randomUUID()}`;
  let started = false;
  try {
    options.sql(`begin;
      insert into auth.users(id,instance_id,aud,role,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values ('${userId}','00000000-0000-0000-0000-000000000000','authenticated','authenticated','','','{"provider":"github","providers":["github"]}','{}',now(),now());
      insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at,last_sign_in_at) values ('10000000-0000-4000-8000-000000009001','${userId}','github','${githubId}', '{"sub":"${githubId}","user_name":"fixture-concurrent","full_name":"Concurrent fixture"}',now(),now(),now());
      insert into auth.sessions(id,user_id,aal,created_at,updated_at) values ('${sessionId}','${userId}','aal1',now(),now()); commit;`);
    options.sql(`update auth.users set confirmation_token='', recovery_token='', email_change_token_current='', email_change_token_new='', email_change='', phone_change_token='', phone_change='', reauthentication_token='' where id='${userId}';`);
    const command = `begin; set local role authenticated;
      set local request.jwt.claims = '${JSON.stringify(claims)}';
      select public.activate_github_account(); commit;`;
    const results = await Promise.all([options.parallelSql(command), options.parallelSql(command)]);
    for (const result of results) {
      const row = result.split('\n').find((line) => line.startsWith('{'));
      const value: unknown = row ? JSON.parse(row) : null;
      if (!record(value) || value['status'] !== 'active') throw new Error('Concurrent account activation failed.');
    }
    if (options.sql(`select (select count(*) from private.accounts where auth_user_id = '${userId}')::text || ':' || (select count(*) from public.profiles where github_id = '${githubId}')::text;`).trim() !== '1:1') {
      throw new Error('Concurrent account activation duplicated a mapping/profile.');
    }
    process.stdout.write('Concurrent SQL activation: 2 independent transactions, exactly 1 mapping/profile.\n');
    const edit = (name: string): string => `begin; set local role authenticated;
      set local request.jwt.claims = '${JSON.stringify(claims)}';
      select public.update_display_name(jsonb_build_object('displayName','${name}','expectedRevision',0)); commit;`;
    const saves = await Promise.allSettled([options.parallelSql(edit('Concurrent name one')), options.parallelSql(edit('Concurrent name two'))]);
    const accepted = saves.filter((result) => result.status === 'fulfilled');
    const conflicts = saves.filter((result) => result.status === 'rejected' && result.reason instanceof Error
      && 'stderr' in result.reason && typeof result.reason.stderr === 'string' && result.reason.stderr.includes('A newer display name has been saved.'));
    if (accepted.length !== 1 || conflicts.length !== 1
      || options.sql(`select name_revision from private.accounts where auth_user_id='${userId}';`).trim() !== '1') {
      throw new Error('Concurrent name saves did not enforce a single winning revision.');
    }
    process.stdout.write('Concurrent profile save: 1 accepted, 1 revision conflict, final private revision 1.\n');

    const settings: Readonly<Record<string, string>> = {
      GOTRUE_DB_DRIVER: 'postgres', GOTRUE_DB_DATABASE_URL: 'postgres://supabase_auth_admin:postgres@supabase_db_tryit-foundation-test:5432/postgres',
      GOTRUE_JWT_SECRET: secret, GOTRUE_SITE_URL: 'http://127.0.0.1:5173', API_EXTERNAL_URL: 'http://127.0.0.1:54323',
      GOTRUE_API_HOST: '0.0.0.0', GOTRUE_API_PORT: '9999',
      GOTRUE_EXTERNAL_EMAIL_ENABLED: 'false', GOTRUE_EXTERNAL_PHONE_ENABLED: 'false', GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED: 'false',
      GOTRUE_CUSTOM_OAUTH_ENABLED: 'false', GOTRUE_OAUTH_SERVER_ENABLED: 'false', GOTRUE_PASSKEY_ENABLED: 'false',
      GOTRUE_SAML_ENABLED: 'false', GOTRUE_EXTERNAL_WEB3_ETHEREUM_ENABLED: 'false', GOTRUE_EXTERNAL_WEB3_SOLANA_ENABLED: 'false',
      GOTRUE_SECURITY_MANUAL_LINKING_ENABLED: 'false', GOTRUE_DISABLE_SIGNUP: 'false',
      GOTRUE_EXTERNAL_GITHUB_ENABLED: 'true', GOTRUE_EXTERNAL_GITHUB_CLIENT_ID: 'synthetic-local-client', GOTRUE_EXTERNAL_GITHUB_SECRET: 'synthetic-local-secret',
      GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI: 'http://127.0.0.1:54323/callback',
      GOTRUE_URI_ALLOW_LIST: 'http://127.0.0.1:5173/auth/callback,http://127.0.0.1:4173/auth/callback',
      GOTRUE_HOOK_BEFORE_USER_CREATED_ENABLED: 'true', GOTRUE_HOOK_BEFORE_USER_CREATED_URI: 'pg-functions://postgres/private/before_user_created',
      GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_ENABLED: 'true', GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_URI: 'pg-functions://postgres/private/github_access_token',
      GOTRUE_LOG_LEVEL: 'error',
    };
    writeFileSync(envFile, Object.entries(settings).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600 });
    options.docker(['run', '-d', '--name', name, '--memory', '256m', '--cpus', '1', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--network', 'supabase_network_tryit-foundation-test', '-p', '127.0.0.1:54323:9999', '--env-file', envFile, options.image, 'auth', 'serve']);
    started = true;
    let healthy = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try { healthy = (await fetch('http://127.0.0.1:54323/health', { signal: AbortSignal.timeout(1000) })).ok; }
      catch { healthy = false; }
      if (healthy) break;
      await setTimeout(250);
    }
    if (!healthy) throw new Error('Disposable Auth service failed its health check.');
    const binding = options.docker(['inspect', name, '--format', '{{json .NetworkSettings.Ports}}']);
    const ports: unknown = JSON.parse(binding);
    const bindings: unknown = record(ports) ? ports['9999/tcp'] : null;
    if (!Array.isArray(bindings) || bindings.length !== 1 || !record(bindings[0])
      || bindings[0]['HostIp'] !== '127.0.0.1' || bindings[0]['HostPort'] !== '54323') throw new Error('Auth check listener is not loopback-only.');
    const response = await fetch('http://127.0.0.1:54323/settings');
    const service: unknown = await response.json();
    if (!record(service) || !record(service['external']) || service['external']['github'] !== true
      || Object.entries(service['external']).some(([key, value]) => key !== 'github' && value !== false)) throw new Error('Auth service exposes an alternate provider.');
    const requests: ReadonlyArray<readonly [string, string, Readonly<Record<string, unknown>> | null, boolean]> = [
      ['signup', 'POST', {}, false],
      ['signup', 'POST', { email: 'synthetic@example.invalid', password: 'synthetic-test-password' }, false],
      ['otp', 'POST', { email: 'synthetic@example.invalid' }, false],
      ['otp', 'POST', { phone: '+12025550123' }, false],
      ['token?grant_type=password', 'POST', { email: 'synthetic@example.invalid', password: 'synthetic-test-password' }, false],
      ['token?grant_type=id_token', 'POST', { provider: 'google', id_token: 'synthetic-invalid-token' }, false],
      ['token?grant_type=web3', 'POST', {}, false],
      ['authorize?provider=google', 'GET', null, false],
      ['sso', 'POST', {}, false],
      ['passkeys/authentication/options', 'POST', {}, false],
      ['passkeys/authentication/verify', 'POST', {}, false],
      ['oauth/token', 'POST', {}, false],
      ['recover', 'POST', { email: 'synthetic@example.invalid' }, false],
      ['token?grant_type=refresh_token', 'POST', { refresh_token: '900000000099' }, false],
      ['token?grant_type=pkce', 'POST', { auth_code: 'synthetic-invalid-return', code_verifier: 'synthetic-local-pkce-verifier-for-policy-check-only' }, false],
      ['user/identities/authorize?provider=github', 'GET', null, true],
      ['user', 'PUT', { password: 'synthetic-test-password' }, true],
      ['user', 'PUT', { phone: '+12025550123' }, true],
      ['user', 'PUT', { email: 'synthetic@example.invalid' }, true],
      ['user/identities/10000000-0000-4000-8000-000000009001', 'DELETE', null, true],
    ];
    // Positive authentication control prevents mistaking a bad synthetic JWT for policy denial.
    const current = await fetch('http://127.0.0.1:54323/user', { headers: { Authorization: `Bearer ${token}` } });
    if (!current.ok) {
      writeFileSync(join(options.root, '.local/auth-check-error.log'), (await options.logs(name)).split(secret).join('[redacted]').replace(/eyJ[A-Za-z0-9_.-]+/g, '[redacted]'), { mode: 0o600 });
      const failure: unknown = await current.json();
      const code = record(failure) && typeof failure['error_code'] === 'string' && /^[a-z_]+$/.test(failure['error_code']) ? failure['error_code'] : 'unknown';
      throw new Error(`Auth policy positive-session control failed (${String(current.status)}/${code}).`);
    }
    for (const [path, method, body, authenticated] of requests) {
      const result = await fetch(`http://127.0.0.1:54323/${path}`, { method, redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === null ? {} : { body: JSON.stringify(body) }) });
      if (result.status < 400 || result.status >= 600 || result.status === 429) throw new Error('An alternate Auth request was not denied by policy.');
      const failure: unknown = await result.json();
      const code = record(failure) ? failure['error_code'] : null;
      const expected = path === 'token?grant_type=web3' ? 'web3_provider_disabled'
        : path === 'token?grant_type=refresh_token' ? 'refresh_token_not_found'
        : path === 'token?grant_type=pkce' ? 'flow_state_not_found'
        : path === 'token?grant_type=id_token' ? 'provider_disabled'
        : path === 'token?grant_type=password' || path === 'recover' ? 'email_provider_disabled'
        : path === 'otp' ? (body && 'phone' in body ? 'phone_provider_disabled' : 'email_provider_disabled')
        : path === 'signup' && body && 'email' in body ? 'email_provider_disabled'
        : path.startsWith('passkeys/') ? 'passkey_disabled'
        : path === 'sso' ? 'saml_provider_disabled'
        : path === 'oauth/token' ? 'feature_disabled'
        : path.startsWith('user/identities') ? 'manual_linking_disabled'
        : path === 'signup' && body && Object.keys(body).length === 0 ? 'anonymous_provider_disabled' : null;
      if (typeof code !== 'string' || !/^[a-z0-9_]+$/.test(code)) throw new Error('Missing safe Auth policy error code.');
      process.stdout.write(`Direct Auth ${method} ${path}: ${String(result.status)} ${code}.\n`);
      if (expected && code !== expected) throw new Error(`Auth policy denial mismatch for ${path}: expected ${expected}.`);
    }
    let disabledProviders = 0;
    for (const provider of Object.keys(service['external']).filter((provider) => !['github', 'email', 'phone', 'anonymous_users'].includes(provider))) {
      const result = await fetch(`http://127.0.0.1:54323/authorize?provider=${encodeURIComponent(provider)}`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
      const failure: unknown = await result.json();
      if (result.status !== 400 || !record(failure) || failure['error_code'] !== 'validation_failed') throw new Error(`Disabled external provider policy failed: ${provider}.`);
      disabledProviders += 1;
    }
    if (options.sql(`select count(*) from auth.users where id = '${userId}' and (coalesce(encrypted_password, '') <> '' or coalesce(phone, '') <> '' or coalesce(phone_change, '') <> '' or coalesce(email_change, '') <> '');`).trim() !== '0'
      || options.sql(`select count(*) from auth.identities where user_id = '${userId}';`).trim() !== '1') {
      throw new Error('Denied Auth requests changed credentials or identities.');
    }
    const challenge = createHash('sha256').update('synthetic-local-pkce-verifier-for-policy-check-only').digest('base64url');
    const consent = await fetch(`http://127.0.0.1:54323/authorize?provider=github&redirect_to=http%3A%2F%2F127.0.0.1%3A5173%2Fauth%2Fcallback&code_challenge=${challenge}&code_challenge_method=s256`, { redirect: 'manual' });
    const destination = new URL(consent.headers.get('location') ?? 'http://invalid.local');
    if (consent.status !== 302 || destination.origin !== 'https://github.com' || destination.searchParams.get('scope') !== 'user:email') throw new Error(`GitHub authorization positive control failed (${String(consent.status)}, ${destination.origin}, scope ${destination.searchParams.get('scope') ?? 'absent'}).`);
    process.stdout.write(`Disposable Auth service: GitHub-only provider settings, positive session/authorize controls, ${String(requests.length)} direct denials + ${String(disabledProviders)} external-provider route denials. No provider traffic or real sign-in.\n`);
    options.sql(`begin; set local request.jwt.claims='${JSON.stringify(claims)}'; select public.revoke_own_sessions(); commit;`);
    const revoked = await fetch('http://127.0.0.1:54323/user', {headers:{Authorization:`Bearer ${token}`}});
    if (revoked.status!==401 && revoked.status!==403) throw new Error('Auth accepted a revoked live session.');
    const nextId='20000000-0000-4000-8000-000000009002';
    const nextClaims={...claims,session_id:nextId};
    options.sql(`insert into auth.sessions(id,user_id,aal,created_at,updated_at) values('${nextId}','${userId}','aal1',now(),now());`);
    const nextInput=[Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'),Buffer.from(JSON.stringify(nextClaims)).toString('base64url')].join('.');
    const nextToken=`${nextInput}.${createHmac('sha256',secret).update(nextInput).digest('base64url')}`;
    const beforeClosure=await fetch('http://127.0.0.1:54323/user',{headers:{Authorization:`Bearer ${nextToken}`}});
    if(!beforeClosure.ok) throw new Error('Fresh closure session positive control failed.');
    options.sql(`begin; set local request.jwt.claims='${JSON.stringify(nextClaims)}'; select public.close_own_account('CLOSE'); commit;`);
    const closed=await fetch('http://127.0.0.1:54323/user',{headers:{Authorization:`Bearer ${nextToken}`}});
    if(closed.status!==401 && closed.status!==403) throw new Error('Auth accepted the closed user session.');
    if(options.sql(`select (select count(*) from public.profiles where github_id='${githubId}')+(select count(*) from auth.users where id='${userId}')+(select count(*) from auth.sessions where user_id='${userId}');`).trim()!=='0') throw new Error('Closure left public/account/session data.');
    process.stdout.write('Actual local Auth: positive sessions become unusable after database revocation and confirmed account closure.\n');

  } finally {
    try { if (started) options.docker(['rm', '-f', name]); }
    finally {
      rmSync(envFile, { force: true });
      options.sql(`begin; delete from auth.users where id = '${userId}'; delete from public.profiles where github_id = '${githubId}'; delete from auth.flow_state; delete from private.account_closures where github_hash=private.identity_hash('${githubId}'); commit;`);
    }
  }
}
