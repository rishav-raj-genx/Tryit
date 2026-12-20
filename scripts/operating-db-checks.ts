import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

interface OperatingChecksOptions {
  readonly sql: (query: string) => string;
  readonly parallelSql: (query: string) => Promise<string>;
  readonly untrustedSql: (query: string) => Promise<string>;
}
type SqlResult = PromiseSettledResult<string>;
function fulfilled(result: SqlResult, label: string): string {
  if (result.status !== 'fulfilled') throw new Error(`${label} did not complete.`);
  return result.value;
}
function rejected(result: SqlResult, pattern: RegExp): boolean {
  if (result.status !== 'rejected') return false;
  const reason: unknown = result.reason;
  return reason instanceof Error && pattern.test(reason.message);
}
function literal(value: string): string { return "'" + value.replaceAll("'", "''") + "'"; }
export async function runOperatingChecks(options: OperatingChecksOptions): Promise<void> {
  const run = randomUUID().slice(0,8);
  const marker = `Synthetic operating ${run}`;
  const user = '00000000-0000-4000-8000-000000008101';
  const session = '20000000-0000-4000-8000-000000008101';
  const project = '30000000-0000-4000-8000-000000008101';
  const github = '900000000008101';
  const initial = options.sql("select jsonb_build_object('revision',revision,'paused',participation_paused,'changedAt',changed_at,'events',(select count(*) from private.operating_events)) from private.operating_controls where singleton;").trim();
  const before: unknown = JSON.parse(initial);
  if (typeof before !== 'object' || before === null || !('revision' in before) || before.revision !== 0 || !('paused' in before) || before.paused !== false
    || !('events' in before) || before.events !== 0 || !('changedAt' in before) || typeof before.changedAt !== 'string') throw new Error('Operating race requires the fresh open synthetic singleton.');
  if (options.sql('select (select count(*) from auth.users)+(select count(*) from private.projects);').trim() !== '0') throw new Error('Operating race requires the empty guarded synthetic fixture.');
  const initialChangedAt: string = before.changedAt;
  const request = (n: number): string => `40000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const claims = `select set_config('request.jwt.claims',${literal(JSON.stringify({sub:user,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,session_id:session,amr:[{method:'oauth'}],app_metadata:{provider:'github',providers:['github']}}))},true);set local role authenticated;`;
  const save = (id: number, revision: number, title: string): string => `select public.mutate_project(${literal(JSON.stringify({action:'save',projectId:project,requestId:request(id),expectedRevision:revision,fields:{title}}))});`;
  const mode = (paused: boolean, message: string, revision: number, reason: string): string => `select private.operator_set_operating_mode(${String(paused)},${literal(message)},${literal(marker+' '+reason)},${String(revision)});`;
  const tasks: Promise<SqlResult>[] = [];
  const start = (query: string): Promise<SqlResult> => {
    const result = Promise.allSettled([options.parallelSql(query)]).then((results): SqlResult => {
      const row = results[0];
      return row;
    });
    tasks.push(result);
    return result;
  };
  async function witness(name: string, predicate: string): Promise<void> {
    const end = Date.now()+5000;
    while (Date.now()<end) {
      if (options.sql(`select count(*) from pg_stat_activity where application_name=${literal(name)} and ${predicate};`).trim() === '1') return;
      await setTimeout(25);
    }
    throw new Error('Operating race lock/sleep witness was not observed.');
  }
  const failedTrigger = `tryit_operating_audit_${run}`;
  let triggerCreated = false;
  let temporaryGrants = false;
  const memberSchema = options.sql("select has_schema_privilege('authenticated','private','USAGE');").trim();
  const serviceSchema = options.sql("select has_schema_privilege('service_role','private','USAGE');").trim();
  function restoreGrants(): void {
    options.sql(`revoke execute on function private.operator_set_operating_mode(boolean,text,text,integer) from authenticated;
      revoke select,update on private.operating_controls from service_role;revoke insert on private.operating_events from service_role;
      ${memberSchema==='f'?'revoke usage on schema private from authenticated;':''}
      ${serviceSchema==='f'?'revoke usage on schema private from service_role;':''}`);
    temporaryGrants = false;
  }
  const failures: unknown[] = [];
  try {
    const principal = await options.untrustedSql("begin;set local role authenticated;select session_user::text||':'||current_user::text;commit;");
    if (!principal.includes('authenticator:authenticated')) throw new Error('Untrusted operating principal positive control failed.');
    if (options.sql("select rolbypassrls from pg_roles where rolname='service_role';").trim() !== 't') throw new Error('Expected local service-role bypass witness is unavailable.');
    if (options.sql("select has_function_privilege('authenticated','private.operator_set_operating_mode(boolean,text,text,integer)','EXECUTE') or has_table_privilege('service_role','private.operating_controls','SELECT') or has_table_privilege('service_role','private.operating_controls','UPDATE') or has_table_privilege('service_role','private.operating_events','INSERT');").trim() !== 'f') throw new Error('Operating principal test requires original denied grants.');
    options.sql(`begin;grant usage on schema private to authenticated,service_role;
      grant execute on function private.operator_set_operating_mode(boolean,text,text,integer) to authenticated;
      grant select,update on private.operating_controls to service_role;grant insert on private.operating_events to service_role;commit;`);
    temporaryGrants = true;
    const untrustedOperator = await Promise.allSettled([options.untrustedSql(`begin;set local role authenticated;${mode(true,'Synthetic denied operator',0,'untrusted operator')}commit;`)]);
    const untrustedWrite = await Promise.allSettled([options.untrustedSql("begin;set local role service_role;update private.operating_controls set participation_paused=true,public_message='Synthetic denied direct update',revision=revision+1 where singleton;commit;")]);
    const untrustedAudit = await Promise.allSettled([options.untrustedSql(`begin;set local role service_role;insert into private.operating_events(revision,participation_paused,public_message,principal,reason) values(99,true,'Synthetic denied insert','postgres',${literal(marker+' forged audit')});commit;`)]);
    for (const [rows,pattern] of [[untrustedOperator,/trusted infrastructure operator/],[untrustedWrite,/restricted to trusted infrastructure/],[untrustedAudit,/restricted to trusted infrastructure/]] as const) {
      const result=rows[0];
      if (!rejected(result,pattern)) throw new Error('Untrusted database principal bypassed operating protection.');
    }
    if (options.sql("select revision::text||':'||participation_paused from private.operating_controls where singleton;").trim() !== '0:false' || options.sql('select count(*) from private.operating_events;').trim() !== '0') throw new Error('Untrusted principal changed mode or audit.');
    restoreGrants();
    options.sql(`begin;insert into auth.users(id,raw_app_meta_data) values('${user}','{"provider":"github","providers":["github"]}');
      insert into auth.identities(id,user_id,provider,provider_id,identity_data) values('10000000-0000-4000-8000-000000008101','${user}','github','${github}','{"sub":"${github}","user_name":"operating-native-fixture"}');
      insert into auth.sessions(id,user_id,aal) values('${session}','${user}','aal1');${claims}select public.activate_github_account();
      select public.mutate_project(${literal(JSON.stringify({action:'create',projectId:project,requestId:request(8101),expectedRevision:0,fields:{title:'Before pause'}}))});commit;`);
    const writerName = `tryit-ops-writer-${run}`;
    const pauseName = `tryit-ops-pause-${run}`;
    const lateName = `tryit-ops-late-${run}`;
    const repeatableName = `tryit-ops-repeatable-${run}`;
    const writing = start(`set application_name=${literal(writerName)};begin;${claims}${save(8102,0,'Committed before pause')}select pg_sleep(1);commit;`);
    await witness(writerName,"wait_event='PgSleep'");
    const pausing = start(`set application_name=${literal(pauseName)};begin;${mode(true,'Synthetic native maintenance',0,'writer-first pause')}select pg_sleep(1);commit;`);
    await witness(pauseName,"wait_event_type='Lock' and wait_event='advisory'");
    const late = start(`set application_name=${literal(lateName)};begin;${claims}${save(8103,1,'Forbidden late activity')}commit;`);
    await witness(lateName,"wait_event_type='Lock' and wait_event='advisory'");
    const repeatable = start(`set application_name=${literal(repeatableName)};begin isolation level repeatable read;${claims}select public.get_own_project('${project}');${save(8104,1,'Forbidden stale snapshot')}commit;`);
    await witness(repeatableName,"wait_event_type='Lock' and wait_event='advisory'");
    fulfilled(await writing,'Pre-pause writer');
    await witness(pauseName,"wait_event='PgSleep'");
    if (options.sql("select public.get_operating_status()->>'participationPaused';").trim() !== 'false') throw new Error('Uncommitted pause was falsely published.');
    fulfilled(await pausing,'Operator pause');
    if (!rejected(await late,/New participation is temporarily paused/)) throw new Error('Queued late writer bypassed committed pause.');
    if (!rejected(await repeatable,/could not serialize access due to concurrent update|New participation is temporarily paused/)) throw new Error('Stale transaction snapshot bypassed committed pause.');
    if (options.sql(`select title||':'||revision from private.projects where id='${project}';`).trim() !== 'Committed before pause:1') throw new Error('Paused writer changed the project.');
    if (options.sql(`select count(*) from private.project_requests where actor='${user}' and request_id in('${request(8103)}','${request(8104)}');`).trim() !== '0') throw new Error('Rejected participation left a receipt.');
    const replay = options.sql(`begin;${claims}${save(8102,0,'Committed before pause')}commit;`);
    if (!replay.includes('"revision": 1')) throw new Error('Accepted retry did not reconcile during pause.');
    const blocked = await start(`begin;${claims}${save(8105,1,'Forbidden after pause')}commit;`);
    if (!rejected(blocked,/New participation is temporarily paused/)) throw new Error('Pause-first writer was accepted.');
    options.sql(mode(false,'',1,'reviewed resume'));
    fulfilled(await start(`begin;${claims}${save(8106,1,'Resumed activity')}commit;`),'Resumed writer');
    if (options.sql(`select title||':'||revision from private.projects where id='${project}';`).trim() !== 'Resumed activity:2') throw new Error('Resumed write positive control failed.');
    const operatorA = `tryit-ops-operator-a-${run}`;
    const operatorB = `tryit-ops-operator-b-${run}`;
    const first = start(`set application_name=${literal(operatorA)};begin;${mode(true,'Synthetic operator A pause',2,'operator A')}select pg_sleep(0.8);commit;`);
    await witness(operatorA,"wait_event='PgSleep'");
    const competing = start(`set application_name=${literal(operatorB)};begin;${mode(true,'Synthetic operator B pause',2,'operator B')}commit;`);
    await witness(operatorB,"wait_event_type='Lock' and wait_event='advisory'");
    fulfilled(await first,'First operator');
    if (!rejected(await competing,/Operating mode changed/)) throw new Error('Competing stale operator overwrote a pause.');
    if (options.sql('select count(*) from private.operating_events;').trim() !== '3') throw new Error('Operating CAS race created an extra audit event.');
    options.sql(mode(false,'',3,'reviewed operator-race resume'));
    options.sql(`begin;create function private.${failedTrigger}() returns trigger language plpgsql set search_path='' as $$begin raise exception 'Synthetic operating audit failure';end;$$;
      create trigger ${failedTrigger} before insert on private.operating_events for each row execute function private.${failedTrigger}();commit;`);
    triggerCreated = true;
    const failedAudit = await start(mode(true,'Synthetic rejected audit pause',4,'audit rollback'));
    if (!rejected(failedAudit,/Synthetic operating audit failure/)) throw new Error('Operating audit failure did not abort the change.');
    if (options.sql("select revision::text||':'||participation_paused from private.operating_controls where singleton;").trim() !== '4:false') throw new Error('Failed operating audit left a mode change.');
    if (options.sql('select count(*) from private.operating_events;').trim() !== '4') throw new Error('Failed operating audit left an event.');

  } catch (error: unknown) {
    failures.push(error);
  }
  try {
    await Promise.all(tasks);
    if (temporaryGrants) restoreGrants();
    if (triggerCreated) options.sql(`drop trigger ${failedTrigger} on private.operating_events;drop function private.${failedTrigger}();`);
    const unexpected = options.sql(`select count(*) from private.operating_events where reason not like ${literal(marker+'%')};`).trim();
    if (unexpected !== '0') throw new Error('Refuse cleanup of unowned operating decisions.');
    options.sql(`begin;delete from private.project_requests where project_id='${project}';update private.projects set state='deleted' where id='${project}';delete from private.projects where id='${project}';
      select private.cleanup_account_data('${user}','${github}');delete from private.account_closures where github_hash=private.identity_hash('${github}');
      delete from private.operating_events where reason like ${literal(marker+'%')};
      update private.operating_controls set participation_paused=false,public_message='',revision=0,changed_at=${literal(initialChangedAt)}::timestamptz where singleton;commit;`);
    if (options.sql('select (select count(*) from auth.users)+(select count(*) from private.projects)+(select count(*) from private.operating_events);').trim() !== '0') throw new Error('Operating native fixture cleanup incomplete.');
  } catch (error: unknown) {
    failures.push(error);
  }
  if (failures.length > 0) throw new AggregateError(failures,'Operating checks or cleanup failed.');
  process.stdout.write('Concurrent operating controls: actual authenticator-session operator/direct-table/audit denials despite accidental member/service grants; witnessed writer-first pause drain, queued late-writer denial, repeatable-read fail-closed snapshot, pause-first denial, accepted receipt reconciliation, resume positive, operator CAS race and audit rollback passed.\n');
}
