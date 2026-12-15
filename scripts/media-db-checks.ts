import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { buildMedia } from './build-media.ts';
import { imageFixture, jpegExif } from './media-fixtures.ts';
import { edgeImage, storageEnvironment, storageImage, type MediaRuntimeOptions } from './media-storage.ts';
import { isRecord } from '../supabase/functions/_shared/media-contracts.ts';
import { inspectImage } from '../supabase/functions/_shared/image-input.ts';
const authImage = 'public.ecr.aws/supabase/gotrue:v2.199.0@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f';
const restImage = 'public.ecr.aws/supabase/postgrest:v16.7@sha256:0afce71736e4864fddcfe3c77b8cea5861e62252dba3639dc449ebfea6c643b4';
const owner = '00000000-0000-4000-8000-000000009201'; const peer = '00000000-0000-4000-8000-000000009202';
const project = '30000000-0000-4000-8000-000000009201';const quotaProject = '30000000-0000-4000-8000-000000009202';
const session = '20000000-0000-4000-8000-000000009201';const peerSession = '20000000-0000-4000-8000-000000009202';
const githubId = '900000000009201';const peerGithubId = '900000000009202';
function literal(value: string): string { return `'${value.replaceAll("'", "''")}'`; }
function assert(value: boolean, message: string): asserts value { if (!value) throw new Error(message); }
function numericMetrics(value: unknown, prefix = '', depth = 0): Readonly<Record<string, number>> {
 if (depth > 8 || (!isRecord(value) && !Array.isArray(value))) return {};
 const result: Record<string,number> = {};
 for (const [key, entry] of Object.entries(value)) { const name = prefix ? prefix + '.' + key : key;if (typeof entry === 'number' && Number.isFinite(entry)) result[name] = entry;else Object.assign(result,numericMetrics(entry,name,depth+1)); }return result;
}
export async function runMediaChecks(options: MediaRuntimeOptions): Promise<void> {
 assert(options.sql('select (select count(*) from auth.users)+(select count(*) from private.projects)+(select count(*) from private.project_images)+(select count(*) from private.image_cleanup);').trim() === '0', 'Native media checks require empty guarded fixtures.');
 const secret = randomBytes(32).toString('hex');const envFiles: string[] = [];const started: string[] = [];
 const token = (role: string, user?: string, sessionId?: string): string => {
  const payload = { role, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600, ...(user ? { sub: user, session_id: sessionId, aal:'aal1', amr: [{ method: 'oauth', timestamp:Math.floor(Date.now()/1000) }], app_metadata: { provider: 'github', providers: ['github'] } } : {}) };
  const input = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  return `${input}.${createHmac('sha256', secret).update(input).digest('base64url')}`;
 };
 const service = token('service_role');const member = token('authenticated', owner, session);const other = token('authenticated', peer, peerSession);
 const claims = JSON.stringify({ sub: owner, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600, session_id: session, amr: [{ method: 'oauth' }], app_metadata: { provider: 'github', providers: ['github'] } });
 function launch(name: string, image: string, environment: Readonly<Record<string, string>>, extra: readonly string[] = [], command: readonly string[] = []): void {
  const file = join(options.root, '.local', `${name}.env`);envFiles.push(file);writeFileSync(file, Object.entries(environment).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600 });
  options.docker(['run', '-d', '--name', name, '--memory', name === 'tryit-media-edge' ? '1536m' : '256m', '--cpus', '1', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--network', 'supabase_network_tryit-foundation-test', '--env-file', file, ...extra, image, ...command]);started.push(name);
 }
 async function waitHealthy(url: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) { try { const response = await fetch(url, { signal: AbortSignal.timeout(1000) });if (response.ok || response.status === 404) return; } catch (error: unknown) { if (!(error instanceof Error)) throw error; } await setTimeout(100); }
  throw new Error('Native media service did not become healthy.');
 }
 async function rpc(name: string, input: Readonly<Record<string, unknown>>, auth = member): Promise<{ readonly response: Response; readonly body: unknown }> {
  const response = await fetch(`http://127.0.0.1:54325/rpc/${name}`, { method: 'POST', body: JSON.stringify(input), headers: { Authorization: `Bearer ${auth}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(12_000) });
  const body: unknown = await response.json();return { response, body };
 }
 async function revision(id = project): Promise<number> {
  const result = await rpc('get_own_project', { project_id: id });assert(result.response.ok && isRecord(result.body) && typeof result.body['revision'] === 'number', 'Owner revision lookup failed.');return result.body['revision'];
 }
 async function upload(bytes: Uint8Array, mime: string, id = project, cold = false): Promise<{ readonly status: number; readonly body: unknown; readonly milliseconds: number }> {
  const form = new FormData();form.append('metadata', JSON.stringify({ projectId: id, requestId: randomUUID(), expectedRevision: await revision(id), alt: 'Synthetic screenshot' }));form.append('image', new Blob([new Uint8Array(bytes)], { type: mime }), 'fixture');
  const time = performance.now();const response = await fetch('http://127.0.0.1:54326/process-image', { method: 'POST', body: form, headers: { Authorization: `Bearer ${member}`, ...(cold ? { 'x-fixture-cold': 'true' } : {}) }, signal: AbortSignal.timeout(20_000) });
  const body: unknown = await response.json();return { status: response.status, body, milliseconds: performance.now() - time };
 }
 async function sign(id: string, auth?: string, variant = 'display'): Promise<string> {
  const response = await fetch(`http://127.0.0.1:54326/media-access?imageId=${id}&variant=${variant}`, { headers: auth ? { Authorization: `Bearer ${auth}` } : {}, signal: AbortSignal.timeout(12_000) });
  const body: unknown = await response.json();assert(response.ok && isRecord(body) && typeof body['url'] === 'string' && body['expiresIn'] === 60, 'Authorized server signing failed.');assert(response.headers.get('cache-control') === 'private, no-store', 'Signing response was cacheable.');return body['url'];
 }
 async function cleanup(): Promise<void> {
  const response = await fetch('http://127.0.0.1:54326/cleanup-images', { method: 'POST', headers: { Authorization: `Bearer ${service}` }, signal: AbortSignal.timeout(12_000) });assert(response.ok, 'Native cleanup did not succeed.');
 }
 let completed = false; let expiration: Promise<void> | undefined;
 try {
  const bundle = buildMedia();mkdirSync(join(bundle.directory, 'main'));cpSync(join(options.root, 'scripts/fixtures/media-edge-main.ts'), join(bundle.directory, 'main/index.ts'));
  mkdirSync(join(bundle.directory,'repository-fixture'));mkdirSync(join(bundle.directory,'repository-provider'));
  writeFileSync(join(bundle.directory,'repository-fixture/index.ts'),readFileSync(join(options.root,'scripts/fixtures/repository-function.ts'),'utf8').replace('../../supabase/functions/','../functions/'));
  cpSync(join(options.root,'scripts/fixtures/repository-provider.ts'),join(bundle.directory,'repository-provider/index.ts'));
  launch('tryit-repository-provider',edgeImage,{},['-p','127.0.0.1:54329:9000','--mount',`type=bind,src=${bundle.directory},dst=/work,readonly`],['start','--main-service','/work/repository-provider']);
  launch('tryit-media-storage', storageImage, storageEnvironment(secret), ['--tmpfs', '/var/lib/storage:rw,size=32m', '-p', '127.0.0.1:54324:5000']);
  launch('tryit-media-auth',authImage,{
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
    },['-p','127.0.0.1:54323:9999'],['auth','serve']);
  launch('tryit-media-rest', restImage, { PGRST_DB_URI: 'postgres://authenticator:postgres@supabase_db_tryit-foundation-test:5432/postgres', PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: secret, PGRST_SERVER_PORT: '3000', PGRST_LOG_LEVEL: 'crit' }, ['-p', '127.0.0.1:54325:3000']);
  launch('tryit-media-edge', edgeImage, { SAFETY_REST_URL:'http://tryit-media-rest:3000',SAFETY_ALLOWED_ORIGIN:'http://127.0.0.1:4173',SAFETY_SOURCE_HEADER:'x-real-ip',SAFETY_SOURCE_SALT:secret,REPOSITORY_REST_URL:'http://tryit-media-rest:3000',REPOSITORY_ALLOWED_ORIGIN:'http://127.0.0.1:4173',MEDIA_REST_URL: 'http://tryit-media-rest:3000', MEDIA_STORAGE_URL: 'http://tryit-media-storage:5000', MEDIA_STORAGE_PUBLIC_URL: 'http://127.0.0.1:54324', SUPABASE_SERVICE_ROLE_KEY: service, MEDIA_ALLOWED_ORIGIN: 'http://127.0.0.1:4173' }, ['-p', '127.0.0.1:54326:9000', '--mount', `type=bind,src=${bundle.directory},dst=/work,readonly`], ['start', '--main-service', '/work/main']);
  await Promise.all([waitHealthy('http://127.0.0.1:54323/health'),waitHealthy('http://127.0.0.1:54324/status'), waitHealthy('http://127.0.0.1:54325/'), waitHealthy('http://127.0.0.1:54326/'),waitHealthy('http://127.0.0.1:54329/')]);
  options.sql(`begin; insert into auth.users(id,raw_app_meta_data) values('${owner}','{"provider":"github","providers":["github"]}'),('${peer}','{"provider":"github","providers":["github"]}');
   update auth.users set instance_id='00000000-0000-0000-0000-000000000000',aud='authenticated',role='authenticated',raw_user_meta_data='{}',email=case when id='${owner}' then '' else null end,encrypted_password='',confirmation_token='',recovery_token='',email_change_token_current='',email_change_token_new='',email_change='',phone_change_token='',phone_change='',reauthentication_token='',created_at=now(),updated_at=now() where id in('${owner}','${peer}');
   insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at,last_sign_in_at) values('10000000-0000-4000-8000-000000009201','${owner}','github','${githubId}','{"sub":"${githubId}","user_name":"nisha","full_name":"Nisha"}',now(),now(),now()),('10000000-0000-4000-8000-000000009202','${peer}','github','${peerGithubId}','{"sub":"${peerGithubId}","user_name":"fixture-native-peer"}',now(),now(),now());
   insert into auth.sessions(id,user_id,aal,created_at,updated_at) values('${session}','${owner}','aal1',now(),now()),('${peerSession}','${peer}','aal1',now(),now());set local request.jwt.claims=${literal(claims)};select public.activate_github_account();commit;`);
  const authProbe=await fetch('http://127.0.0.1:54323/user',{headers:{Authorization:'Bearer '+member}});assert(authProbe.ok,'Native Auth fixture positive control failed ('+String(authProbe.status)+').');
  for (const id of [project, quotaProject]) {
   const create = await rpc('mutate_project', { input: { action: 'create', projectId: id, requestId: randomUUID(), expectedRevision: 0, fields: { title: 'Native media fixture', tagline: 'Synthetic fixture', description: 'Synthetic fixture', liveUrl: `https://demo.example.com/${id}`, repositoryUrl: `https://github.com/fixture/media-${id}` } } });assert(create.response.ok, 'Native project creation failed.');
  }
  process.stdout.write('Native media services healthy: digest-pinned Storage/PostgREST/Edge, loopback only; signed owner positive control.\n');
  const sample = imageFixture('jpeg');const metadata = jpegExif(sample.bytes);const positive = await upload(metadata, 'image/jpeg', project, true);
  assert(positive.status === 200 && isRecord(positive.body) && typeof positive.body['imageId'] === 'string', `Native encoded upload failed (${String(positive.status)}).`);const imageId = positive.body['imageId'];
  const ownUrl = await sign(imageId, member);const read = await fetch(ownUrl);assert(read.ok, 'Signed draft image read failed.');const bytes = new Uint8Array(await read.arrayBuffer());assert(inspectImage(bytes, 'image/jpeg').format === 'jpeg' && !new TextDecoder().decode(bytes).includes('Exif'), 'Stored original or metadata leaked.');
  const path = options.sql(`select display_path from private.project_images where id='${imageId}';`).trim();
  for (const auth of [member, other]) {
   const deniedSign = await fetch(`http://127.0.0.1:54324/object/sign/project-screenshots/${path}`, { method: 'POST', body: JSON.stringify({ expiresIn: 86400 }), headers: { Authorization: `Bearer ${auth}`, 'content-type': 'application/json' } });assert(!deniedSign.ok, 'Client minted a long-lived URL.');
   const deniedPut = await fetch(`http://127.0.0.1:54324/object/project-screenshots/${path}.original.png`, { method: 'POST', body: new Uint8Array(sample.bytes), headers: { Authorization: `Bearer ${auth}`, 'content-type': 'image/jpeg' } });assert(!deniedPut.ok, 'Client uploaded directly to private bucket.');
  }
  const bucketQuota = await fetch(`http://127.0.0.1:54324/object/project-screenshots/${path}.oversized.jpg`, { method: 'POST', headers: { Authorization: `Bearer ${service}`, 'content-type': 'image/jpeg' }, body: new Uint8Array(180_001) });assert(!bucketQuota.ok, 'Native bucket ignored file size limit.');
  const directUploadSign = await fetch(`http://127.0.0.1:54324/object/upload/sign/project-screenshots/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${member}`, 'content-type': 'application/json' }, body: '{}' });assert(!directUploadSign.ok, 'Client minted a signed upload URL.');
  const peerRead = await fetch(`http://127.0.0.1:54326/media-access?imageId=${imageId}&variant=display`, { headers: { Authorization: `Bearer ${other}` } });assert(peerRead.status === 403, 'Peer read private draft image.');
  const publicObject = await fetch(`http://127.0.0.1:54324/object/public/project-screenshots/${path}`);assert(!publicObject.ok, 'Private bucket exposed public object.');
  const extraTtl = await fetch(`http://127.0.0.1:54326/media-access?imageId=${imageId}&variant=display&expiresIn=86400`, { headers: { Authorization: `Bearer ${member}` } });assert(extraTtl.status === 400, 'Server accepted client TTL override.');
  options.sql(`update private.projects set state='published',first_published_at=clock_timestamp(),repository_key=sha256('repo'),demo_key=sha256('demo') where id='${project}';`);
  const expirationUrl = await sign(imageId);const expirationStarted = Date.now();
  expiration = (async (): Promise<void> => { await setTimeout(62_000);const expired = await fetch(expirationUrl, { cache: 'no-store' });assert(!expired.ok, 'Native Storage accepted expired 60-second URL.');assert(Date.now() - expirationStarted >= 60_000, 'Expiry assertion ran too early.');process.stdout.write('Native Storage signed read: valid before expiry, denied after actual 60-second expiry.\n'); })();
  // Handle any eventual rejection immediately while independent checks run.
  const expiryResult = Promise.allSettled([expiration]);
  options.sql(`update private.projects set visibility='hidden',revision=revision+1 where id='${project}';`);
  const hidden = await fetch(`http://127.0.0.1:54326/media-access?imageId=${imageId}&variant=display`);assert(hidden.status === 403, 'Hide did not revoke new signing.');
  const residual = await fetch(expirationUrl);assert(residual.ok, 'Expected documented residual signed-URL window was not observed.');await residual.body?.cancel();
  options.sql(`update private.projects set visibility='visible',revision=revision+1 where id='${project}';`);
  options.sql(`update private.projects set state='withdrawn',revision=revision+1 where id='${project}';`);
  const withdrawn = await fetch(`http://127.0.0.1:54326/media-access?imageId=${imageId}&variant=display`);assert(withdrawn.status === 403, 'Withdrawal did not revoke fresh signing.');
  options.sql(`update private.projects set state='published',revision=revision+1 where id='${project}';`);
  const preserved = await fetch(expirationUrl);assert(preserved.ok, 'Expiry witness object was unexpectedly removed.');
  for (const invalid of [new TextEncoder().encode('<svg onload="alert(1)"/>'), sample.bytes.subarray(0, -2)]) {
   const rejected = await upload(invalid, 'image/jpeg');assert(rejected.status === 400, 'Invalid bytes accepted.');
  }
  assert(options.sql(`select count(*) from storage.objects where bucket_id='project-screenshots';`).trim() === '2', 'Invalid processing left physical object metadata.');
  const benchmarks: unknown[] = [];
  for (const format of ['jpeg', 'png', 'webp'] as const) {
   const fixture = imageFixture(format, 2000, 2000, format === 'jpeg');assert(fixture.bytes.length <= 2_000_000, 'Benchmark input exceeded accepted byte limit.');
   const ids: string[] = [];
   for (const mode of ['cold','warm'] as const) {
    const measured = await upload(fixture.bytes, fixture.mime, quotaProject, mode === 'cold');
    assert(measured.status === 200 && isRecord(measured.body) && typeof measured.body['imageId'] === 'string', `Bounded Edge ${mode} benchmark failed for ${format} (${String(measured.status)}).`);
    ids.push(measured.body['imageId']);
    const record = options.sql(`select display_width||':'||display_height||':'||display_bytes||':'||thumbnail_bytes from private.project_images where id='${measured.body['imageId']}';`).trim();
    const metricsResponse=await fetch('http://127.0.0.1:54326/__media_metrics');assert(metricsResponse.ok,'Native runtime metrics unavailable.');const metrics:unknown=await metricsResponse.json();
    benchmarks.push({nativeRuntimeMetrics:numericMetrics(metrics),format,mode,pixels:4_000_000,inputBytes:fixture.bytes.length,milliseconds:measured.milliseconds,variants:record,enforcedMemoryMb:256,enforcedCpuMs:2000});
   }
   for (const id of ids) { const removal=await rpc('remove_project_image',{input:{imageId:id,expectedRevision:await revision(quotaProject)}});assert(removal.response.ok,'Benchmark screenshot removal failed.');await cleanup(); }
  }
  const simultaneousFixture=imageFixture('png',2000,2000);
  const simultaneous=await Promise.all([project,quotaProject].map(async(id:string):Promise<void>=>{
   const result=await upload(simultaneousFixture.bytes,simultaneousFixture.mime,id,true);assert(result.status===200&&isRecord(result.body)&&typeof result.body['imageId']==='string','Concurrent Edge worker processing failed.');
   const removal=await rpc('remove_project_image',{input:{imageId:result.body['imageId'],expectedRevision:await revision(id)}});assert(removal.response.ok,'Concurrent fixture removal failed.');
  }));assert(simultaneous.length===2,'Concurrent worker witness missing.');await cleanup();
  const quotaResults = await Promise.all(Array.from({ length: 4 }, async (): Promise<boolean> => {
   const requestId = randomUUID();for (let attempt = 0; attempt < 8; attempt += 1) {
    const result = await rpc('reserve_project_image', { input: { projectId: quotaProject, requestId, expectedRevision: await revision(quotaProject), alt: 'Concurrent slot fixture' } });
    if (result.response.ok) return true;
    if (isRecord(result.body) && result.body['code'] === '54000') return false;
    assert(isRecord(result.body) && result.body['code'] === '40001', 'Unexpected concurrent reservation failure.');
   }throw new Error('Concurrent reservation did not converge.');
  }));assert(quotaResults.filter(Boolean).length === 3 && quotaResults.filter(value => !value).length === 1, 'Concurrent three-slot limit failed.');
  options.sql(`update private.project_images set expires_at=clock_timestamp()-interval '61 seconds' where project_id='${quotaProject}' and status='pending';`);await Promise.all([cleanup(),cleanup()]);
  assert(options.sql(`select count(*) from private.project_images where project_id='${quotaProject}' and status='pending';`).trim() === '0', 'Abandoned reservation cleanup failed.');
  const expiry = (await expiryResult)[0];assert(expiry.status === 'fulfilled', 'Actual signed expiry proof failed.');
  const removalUrl = await sign(imageId);
  const removed = await fetch('http://127.0.0.1:54326/media-access', { method: 'DELETE', headers: { Authorization: `Bearer ${member}`, 'content-type': 'application/json' }, body: JSON.stringify({ imageId, expectedRevision: await revision() }) });assert(removed.ok, 'Native screenshot removal failed.');
  const oldUrl = await fetch(removalUrl);assert(!oldUrl.ok, 'Physical removal left a still-valid URL readable.');
  const freshAfterRemoval = await fetch(`http://127.0.0.1:54326/media-access?imageId=${imageId}&variant=display`);assert(freshAfterRemoval.status === 403, 'Removed screenshot could be signed.');
  assert(options.sql(`select count(*) from storage.objects where bucket_id='project-screenshots' and name=${literal(path)};`).trim() === '0', 'Removed object remained stored.');
  options.docker(['stop', 'tryit-media-storage']);
  const outage = await upload(sample.bytes, 'image/jpeg', project, true);assert(outage.status === 503, 'Storage outage did not fail safely.');
  assert(options.sql(`select count(*) from private.image_cleanup where image_id in (select id from private.project_images where project_id='${project}');`).trim() !== '0', 'Storage outage cleanup was not queued.');
  options.docker(['start', 'tryit-media-storage']);await waitHealthy('http://127.0.0.1:54324/status');
  options.sql("update private.image_cleanup set finalize_after=clock_timestamp()-interval '1 second',next_attempt_at=clock_timestamp()-interval '1 second';");await cleanup();
  assert(options.sql("select count(*) from storage.objects where bucket_id='project-screenshots';").trim() === '0', 'Storage API cleanup left fixture objects.');
  const destination = join(options.root, '.local/media-proof.json');writeFileSync(destination, JSON.stringify({ bundleBytes: bundle.bytes, wasmSha256: bundle.wasmSha256, benchmarks, slots: { accepted: 3, denied: 1 }, nativeExpirySeconds: 60, directClientSigningDenied: true }, null, 2));
  const {runProjectBrowserChecks}=await import('./project-browser-checks.ts');
  await runProjectBrowserChecks({root:options.root,sql:options.sql,token:member,owner,githubId,peerId:peer,peerToken:other,cleanupMedia:async()=>{options.sql("update private.image_cleanup set finalize_after=clock_timestamp()-interval '1 second',next_attempt_at=clock_timestamp()-interval '1 second';");options.docker(['stop','tryit-media-storage']);try{await cleanup();assert(options.sql('select count(*) from private.image_cleanup;').trim()!=='0','Closure outage lost cleanup jobs.');}finally{options.docker(['start','tryit-media-storage']);await waitHealthy('http://127.0.0.1:54324/status');}options.sql("update private.image_cleanup set next_attempt_at=clock_timestamp()-interval '1 second';");await cleanup();assert(options.sql("select count(*) from storage.objects where bucket_id='project-screenshots';").trim()==='0','Closure cleanup retained object bytes.');},providerAvailable:async(available:boolean):Promise<void>=>{options.docker([available?'start':'stop','tryit-repository-provider']);if(available)await waitHealthy('http://127.0.0.1:54329/');}});
  completed = true;process.stdout.write('Native media: real decoded variants, EXIF removal, direct storage/signing denials, malformed rejection, 4-MP Edge benchmarks, concurrent slots, removal and abandoned cleanup passed.\n');
 } finally {
  if (expiration) await Promise.allSettled([expiration]);
  if (!completed) {
   const logs = await Promise.allSettled(started.map(async (name: string): Promise<string> => name + ' resource_state=' + options.docker(['inspect', '--format', '{{.State.OOMKilled}}:{{.HostConfig.Memory}}', name]).trim() + '\n' + await options.logs(name)));
   const redacted = logs.map(result => result.status === 'fulfilled' ? result.value : 'diagnostic collection unavailable').join('\n').replaceAll(secret, '[secret redacted]').replaceAll(service, '[service token redacted]').replace(/eyJ[A-Za-z0-9_.-]+/g, '[token redacted]').replace(/postgres(?:ql)?:\/\/[^\s]+/g, '[database URL redacted]');
   writeFileSync(join(options.root, '.local/media-runtime-error.log'), redacted, { mode: 0o600 });
  }
  if (started.includes('tryit-media-storage')) {
   if (options.docker(['inspect', '--format', '{{.State.Running}}', 'tryit-media-storage']).trim() !== 'true') { options.docker(['start', 'tryit-media-storage']);await waitHealthy('http://127.0.0.1:54324/status'); }
   const rows: unknown = JSON.parse(options.sql(`select coalesce(json_agg(name),'[]'::json) from storage.objects where bucket_id='project-screenshots' and (name like '${githubId}/%' or name like '${peerGithubId}/%');`));
   assert(Array.isArray(rows) && rows.every((value: unknown) => typeof value === 'string'), 'Unexpected fixture cleanup paths.');
   if (rows.length) { const removed = await fetch('http://127.0.0.1:54324/object/project-screenshots', { method: 'DELETE', headers: { Authorization: `Bearer ${service}`, 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: rows }), signal: AbortSignal.timeout(10_000) });assert(removed.ok, 'Storage API fixture cleanup failed; metadata deletion is forbidden.'); }
  }
  for (const name of started.reverse()) options.docker(['rm', '-f', name]);for (const file of envFiles) rmSync(file, { force: true });
  options.sql(`begin;delete from private.image_cleanup where image_id in (select id from private.project_images where project_id in (select id from private.projects where owner_id='${owner}'));delete from private.project_images where project_id in (select id from private.projects where owner_id='${owner}');delete from private.project_requests where actor='${owner}';update private.projects set state='deleted' where owner_id='${owner}';delete from private.projects where owner_id='${owner}';delete from private.repository_tickets where actor in ('${owner}','${peer}');delete from private.repository_jobs j where actor in ('${owner}','${peer}') or (actor is null and not exists(select 1 from private.repository_tickets t where t.job_id=j.id));delete from private.repository_aliases;delete from private.repository_cache;delete from private.repository_accounts where actor in ('${owner}','${peer}');update private.repository_budget set active_job=null,lease_until=null,attempts=0,remaining=null,reset_at=null,blocked_until=null,bootstrap_used=false,failures=0;delete from auth.users where id in ('${owner}','${peer}');delete from public.profiles where github_id in ('${githubId}','${peerGithubId}');commit;`);
 }
}