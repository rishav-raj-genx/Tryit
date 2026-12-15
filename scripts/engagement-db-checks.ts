import { setTimeout } from 'node:timers/promises';
interface EngagementChecks { readonly sql: (query: string) => string; readonly parallelSql: (query: string) => Promise<string> }
const project = '30000000-0000-4000-8000-000000008501';
const user = (n: number): string => `00000000-0000-4000-8000-00000000850${String(n)}`;
const session = (n: number): string => `20000000-0000-4000-8000-00000000850${String(n)}`;
const github = (n: number): string => `90000000000850${String(n)}`;
function actor(n: number): string {
  return `set local request.jwt.claims='${JSON.stringify({ sub: user(n), role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600, session_id: session(n), amr: [{ method: 'oauth' }], app_metadata: { provider: 'github', providers: ['github'] } })}';`;
}
function vote(n: number, on: boolean, revision: number, id: number): string {
  return `${actor(n)}select public.set_project_vote('${JSON.stringify({ projectId: project, requestId: `40000000-0000-4000-8000-${String(id).padStart(12, '0')}`, on, expectedRevision: revision })}'::jsonb);`;
}
function assert(value: boolean, message: string): asserts value { if (!value) throw new Error(message); }
async function witness(options: EngagementChecks, name: string, event: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (options.sql(`select exists(select 1 from pg_stat_activity where application_name='${name}' and ${event});`).trim() === 't') return;
    await setTimeout(30);
  }
  throw new Error('Engagement race did not reach its live lock witness.');
}
export async function runEngagementChecks(options: EngagementChecks): Promise<void> {
  assert(options.sql('select (select count(*) from auth.users)+(select count(*) from private.projects)+(select count(*) from private.vote_pairs)+(select count(*) from private.try_clicks);').trim() === '0', 'Engagement concurrency requires empty synthetic fixtures.');
  try {
    for (const n of [1, 2, 3]) options.sql(`begin;
      insert into auth.users(id,raw_app_meta_data) values('${user(n)}','{"provider":"github","providers":["github"]}');
      insert into auth.identities(id,user_id,provider,provider_id,identity_data) values('10000000-0000-4000-8000-00000000850${String(n)}','${user(n)}','github','${github(n)}','{"sub":"${github(n)}","user_name":"fixture-engagement-${String(n)}"}');
      insert into auth.sessions(id,user_id,aal) values('${session(n)}','${user(n)}','aal1');${actor(n)}select public.activate_github_account();commit;`);
    options.sql(`insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,live_url,repository_url,repository_key,demo_key,first_published_at)
      values('${project}','${user(1)}','${github(1)}',decode('8501','hex'),'published','Concurrent engagement','https://demo.example.com/concurrent','https://github.com/fixture/concurrent',decode('8501','hex'),decode('8501','hex'),clock_timestamp()-interval '1 day');`);
    const on = `begin;${vote(2, true, 0, 8501)}commit;`;
    await Promise.all([options.parallelSql(on), options.parallelSql(on)]);
    assert(options.sql('select count(*) from private.vote_intervals;').trim() === '1', 'Duplicate simultaneous ON created extra intervals.');
    const competing = await Promise.allSettled([8502, 8503].map(id => options.parallelSql(`begin;${vote(2, false, 1, id)}commit;`)));
    assert(competing.filter(result => result.status === 'fulfilled').length === 1, 'Competing undo requests did not serialize to one success.');
    const conflict = competing.find(result => result.status === 'rejected');
    assert(conflict?.status === 'rejected' && conflict.reason instanceof Error && 'stderr' in conflict.reason && typeof conflict.reason.stderr === 'string' && conflict.reason.stderr.includes('Vote changed'), 'Competing undo did not produce a revision conflict.');
    const late = options.sql(on);
    assert(late.includes('"on": false'), 'Delayed old ON replay resurrected an undone vote.');
    await Promise.all([options.parallelSql(`begin;${vote(2, true, 2, 8504)}commit;`), options.parallelSql(`begin;${vote(3, true, 0, 8505)}commit;`)]);
    assert(options.sql(`begin;${actor(1)}select public.get_project_engagement('${project}')->>'votes';commit;`).split('\n').includes('2'), 'Independent voters did not produce two votes.');
    const click = `begin;${actor(2)}select public.record_project_click('${project}');commit;`;
    const clicks = await Promise.all([options.parallelSql(click), options.parallelSql(click)]);
    assert(clicks.filter(result => result.split('\n').includes('t')).length === 1, 'Concurrent first clicks were not deduplicated.');
    const first = options.sql('select first_clicked_at from private.try_clicks;'); options.sql(click);
    assert(options.sql('select first_clicked_at from private.try_clicks;') === first, 'Repeated click changed first timestamp.');
    const suspend = options.parallelSql(`set application_name='tryit-engagement-suspend';begin;select id from auth.users where id='${user(2)}' for update;update private.accounts set status='suspended' where auth_user_id='${user(2)}';select pg_sleep(0.8);commit;`);
    await witness(options, 'tryit-engagement-suspend', "wait_event='PgSleep'");
    const blocked = options.parallelSql(`set application_name='tryit-engagement-blocked';begin;${vote(2, false, 3, 8506)}commit;`);
    const blockedResult = Promise.allSettled([blocked]);
    await witness(options, 'tryit-engagement-blocked', "wait_event_type='Lock'");
    await suspend;
    assert((await blockedResult)[0].status === 'rejected', 'Suspension-first still admitted a waiting vote.');
    options.sql(`update private.accounts set status='active' where auth_user_id='${user(2)}';`);
    const writing = options.parallelSql(`set application_name='tryit-engagement-writing';begin;${vote(2, false, 3, 8507)}select pg_sleep(0.8);commit;`);
    await witness(options, 'tryit-engagement-writing', "wait_event='PgSleep'");
    const hide = options.parallelSql(`set application_name='tryit-engagement-hide';update private.projects set visibility='hidden' where id='${project}';`);
    await witness(options, 'tryit-engagement-hide', "wait_event_type='Lock'");
    await Promise.all([writing, hide]);
    assert(options.sql(`select public.get_project_engagement('${project}') is null;`).trim() === 't', 'Write-first hide did not suppress fresh engagement read.');
    options.sql(`update private.projects set visibility='visible' where id='${project}';`);
    const hiding = options.parallelSql(`set application_name='tryit-engagement-hiding';begin;update private.projects set visibility='hidden' where id='${project}';select pg_sleep(0.8);commit;`);
    await witness(options, 'tryit-engagement-hiding', "wait_event='PgSleep'");
    const lateVote = options.parallelSql(`set application_name='tryit-engagement-late';begin;${vote(2, true, 4, 8508)}commit;`);
    const lateResult = Promise.allSettled([lateVote]);
    await witness(options, 'tryit-engagement-late', "wait_event_type='Lock'"); await hiding;
    assert((await lateResult)[0].status === 'rejected', 'Hide-first admitted a waiting vote.');
    options.sql(`update private.projects set visibility='visible' where id='${project}';begin;${actor(2)}select public.close_own_account('CLOSE');commit;`);
    assert(options.sql(`select (select count(*) from private.vote_intervals where voter_id='${user(2)}')+(select count(*) from private.try_clicks);`).trim() === '0', 'Closure did not remove voter/clicker facts.');
    assert(options.sql(`select count(*) from private.vote_intervals where voter_id='${user(3)}';`).trim() === '1', 'Closing a peer erased another voter.');
    process.stdout.write('Concurrent engagement: duplicate ON, competing OFF/conflict, delayed lost-response replay, independent voters, first-click deduplication/time, suspension and both hide lock orders, closure isolation passed.\n');
  } finally {
    for (const n of [1, 2, 3]) options.sql(`select private.cleanup_account_data('${user(n)}','${github(n)}');delete from private.account_closures where github_hash=private.identity_hash('${github(n)}');`);
    options.sql(`delete from private.projects where id='${project}';`);
    assert(options.sql('select (select count(*) from private.vote_intervals)+(select count(*) from private.vote_pairs)+(select count(*) from private.vote_requests)+(select count(*) from private.try_clicks);').trim() === '0', 'Concurrency fixtures escaped cleanup.');
  }
}
