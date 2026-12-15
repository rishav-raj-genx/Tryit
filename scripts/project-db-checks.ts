import { setTimeout } from 'node:timers/promises';

interface ProjectChecks {
  readonly sql: (query: string) => string;
  readonly parallelSql: (query: string) => Promise<string>;
}
const owner = '00000000-0000-4000-8000-000000009101';
const session = '20000000-0000-4000-8000-000000009101';
const githubId = '900000000009101';
const projects = [1, 2, 3, 4].map((value: number): string => `30000000-0000-4000-8000-00000000910${String(value)}`);
function literal(value: string): string { return `'${value.replaceAll("'", "''")}'`; }
function request(operation: string, id: string, revision: number, suffix: number, fields?: Readonly<Record<string, unknown>>): string {
  const input = { action: operation, projectId: id, expectedRevision: revision,
    requestId: `40000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`,
    ...(fields === undefined ? {} : { fields }), ...(operation === 'publish' ? { rightsConfirmed: true } : {}) };
  return `select public.mutate_project(${literal(JSON.stringify(input))}::jsonb);`;
}
function conflict(result: PromiseSettledResult<string>, message: string): boolean {
  return result.status === 'rejected' && result.reason instanceof Error && 'stderr' in result.reason
    && typeof result.reason.stderr === 'string' && result.reason.stderr.includes(message);
}
async function waitFor(options: ProjectChecks, condition: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (options.sql(`select exists(select 1 from pg_stat_activity where ${condition});`).trim() === 't') return;
    await setTimeout(40);
  }
  throw new Error('Project race did not reach the required live lock witness.');
}
// Called only after local-db.ts validates the dedicated engine/container/sentinel.
export async function runProjectChecks(options: ProjectChecks): Promise<void> {
  if (options.sql('select (select count(*) from private.projects)+(select count(*) from private.project_requests)+(select count(*) from auth.users);').trim() !== '0') {
    throw new Error('Project concurrency checks require empty disposable fixtures.');
  }
  const definition = options.sql("select pg_get_functiondef('private.verify_project_repository(text,text,uuid,integer)'::regprocedure);");
  if (!definition.includes("errcode='55000'") || !definition.includes('unavailable')) throw new Error('Expected fail-closed deployment verifier.');
  const claims = JSON.stringify({ sub: owner, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600, session_id: session,
    amr: [{ method: 'oauth' }], app_metadata: { provider: 'github', providers: ['github'] } });
  const asOwner = (statement: string): string => `set local role authenticated; set local request.jwt.claims=${literal(claims)}; ${statement}`;
  const fields = (index: number): Readonly<Record<string, unknown>> => ({ title: 'Race fixture', tagline: 'Try fixture', description: 'Synthetic race fixture',
    liveUrl: `https://demo.example.com/race-${String(index)}`, repositoryUrl: `https://github.com/fixture/race-${String(index)}`, tags: [] });
  const first = projects[0]; const second = projects[1]; const third = projects[2]; const fourth = projects[3];
  if (!first || !second || !third || !fourth) throw new Error('Missing race identifiers.');
  try {
    options.sql(`begin; insert into auth.users(id,raw_app_meta_data) values('${owner}','{"provider":"github","providers":["github"]}');
      insert into auth.identities(id,user_id,provider,provider_id,identity_data) values('10000000-0000-4000-8000-000000009101','${owner}','github','${githubId}',
      '{"sub":"${githubId}","user_name":"fixture-project-race","full_name":"Synthetic maker"}');
      insert into auth.sessions(id,user_id,aal) values('${session}','${owner}','aal1');
      ${asOwner('select public.activate_github_account();')} commit;`);
    for (const [index, id] of projects.entries()) options.sql(`begin; ${asOwner(request('create', id, 0, 9100 + index, fields(index + 1)))} commit;`);
    const denied = await Promise.allSettled([options.parallelSql(`set application_name='tryit-project-publish'; begin; ${asOwner(request('publish', first, 0, 9200))} commit;`)]);
    if (!conflict(denied[0], 'Repository verification is unavailable')) throw new Error('Production publication unexpectedly succeeded.');
    // This replacement exists only in the guarded test database and is restored in finally.
    options.sql(`create or replace function private.verify_project_repository(input_url text,expected_repository_id text,project uuid,revision integer)
      returns table(repository_id text,canonical_url text,checked_at timestamptz) language sql set search_path='' as $$
      select case input_url when 'https://github.com/fixture/race-1' then '99101' when 'https://github.com/fixture/race-2' then '99102'
      when 'https://github.com/fixture/race-3' then '99103' when 'https://github.com/fixture/race-4' then '99104' end,input_url,clock_timestamp(); $$;`);
    const publish = `set application_name='tryit-project-publish'; begin; ${asOwner(request('publish', first, 0, 9201))} commit;`;
    const repeats = await Promise.all([options.parallelSql(publish), options.parallelSql(publish)]);
    const rows = repeats.map((output: string): string | undefined => output.split('\n').find((line: string): boolean => line.startsWith('{')));
    if (!rows[0] || rows[0] !== rows[1] || options.sql(`select revision from private.projects where id='${first}';`).trim() !== '1') {
      throw new Error('Concurrent identical publishes were not idempotent.');
    }
    const competing = await Promise.allSettled([9202, 9203].map((id: number): Promise<string> => options.parallelSql(`begin; ${asOwner(request('publish', second, 0, id))} commit;`)));
    if (competing.filter((result) => result.status === 'fulfilled').length !== 1
      || competing.filter((result) => conflict(result, 'A newer project revision exists.')).length !== 1) throw new Error('Competing publishes did not produce one winner and one revision conflict.');
    for (const [index, id] of [third, fourth].entries()) options.sql(`begin; ${asOwner(request('publish', id, 0, 9204 + index))} commit;`);
    const originalTimes = options.sql('select id,first_published_at from private.projects order by id;');
    process.stdout.write('Concurrent publishes: identical requests return one receipt/revision; distinct requests produce 1 success / 1 revision conflict.\n');

    const hide = Promise.allSettled([options.parallelSql(`set application_name='tryit-project-hide-first'; begin;
      update private.projects set visibility='hidden',revision=revision+1 where id='${third}'; select pg_sleep(5); commit;`)]);
    await waitFor(options, "application_name='tryit-project-hide-first' and wait_event='PgSleep'");
    const edit = Promise.allSettled([options.parallelSql(`set application_name='tryit-project-edit-second'; begin;
      ${asOwner(request('save', third, 1, 9301, { ...fields(3), title: 'Must not be saved' }))} commit;`)]);
    await waitFor(options, "application_name='tryit-project-edit-second' and wait_event_type='Lock'");
    const [hideResults, editResults] = await Promise.all([hide, edit]);
    if (hideResults[0].status !== 'fulfilled' || !conflict(editResults[0], 'This project is restricted.')) throw new Error('Hide-first race did not deny blocked owner edit.');
    if (options.sql(`select title||':'||visibility||':'||revision from private.projects where id='${third}';`).trim() !== 'Race fixture:hidden:2') throw new Error('Hide-first race leaked an edit.');

    const editFirst = Promise.allSettled([options.parallelSql(`set application_name='tryit-project-edit-first'; begin;
      ${asOwner(request('save', fourth, 1, 9302, { ...fields(4), title: 'Edit wins before hide' }))} select pg_sleep(5); commit;`)]);
    await waitFor(options, "application_name='tryit-project-edit-first' and wait_event='PgSleep'");
    const hideSecond = Promise.allSettled([options.parallelSql(`set application_name='tryit-project-hide-second'; begin;
      update private.projects set visibility='hidden',revision=revision+1 where id='${fourth}'; commit;`)]);
    await waitFor(options, "application_name='tryit-project-hide-second' and wait_event_type='Lock'");
    const [editFirstResults, hideSecondResults] = await Promise.all([editFirst, hideSecond]);
    if (editFirstResults[0].status !== 'fulfilled' || hideSecondResults[0].status !== 'fulfilled'
      || options.sql(`select title||':'||visibility||':'||revision from private.projects where id='${fourth}';`).trim() !== 'Edit wins before hide:hidden:3') throw new Error('Edit-first race failed to preserve the subsequent hide.');
    if (options.sql('select id,first_published_at from private.projects order by id;') !== originalTimes) throw new Error('Race changed first publication.');
    if (options.sql(`set role anon; select count(*) from public.project_listings where project_id in ('${third}','${fourth}');`).trim().split('\n').at(-1) !== '0') throw new Error('Hidden race projects remained public.');
    process.stdout.write('Owner edit versus hide: live lock waits witnessed in both orders; hide-first rejects edit, edit-first commits then remains hidden; publication times unchanged.\n');
  } finally {
    // Parallel calls above are bounded; wait for our named fixture transactions before cleanup.
    try { await waitForFixtureCompletion(options); } finally { options.sql(definition); }
    options.sql(`begin; delete from private.project_requests where actor='${owner}'; delete from private.projects where maker_key=private.identity_hash('${githubId}');
      delete from auth.users where id='${owner}'; delete from public.profiles where github_id='${githubId}'; commit;`);
  }
  if (options.sql("select pg_get_functiondef('private.verify_project_repository(text,text,uuid,integer)'::regprocedure);") !== definition) throw new Error('Production verifier restoration failed.');
}
async function waitForFixtureCompletion(options: ProjectChecks): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (options.sql("select count(*) from pg_stat_activity where application_name like 'tryit-project-%' and state<>'idle';").trim() === '0') return;
    await setTimeout(80);
  }
  throw new Error('Named project fixture transactions did not finish; refusing competing cleanup.');
}
