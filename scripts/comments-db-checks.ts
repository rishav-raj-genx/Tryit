import {setTimeout} from 'node:timers/promises';
interface CommentChecks {readonly sql:(query:string)=>string;readonly parallelSql:(query:string)=>Promise<string>}
const project='30000000-0000-4000-8000-000000008601';
const user=(n:number):string=>`00000000-0000-4000-8000-00000000860${String(n)}`;
const github=(n:number):string=>`90000000000860${String(n)}`;
const session=(n:number):string=>`20000000-0000-4000-8000-00000000860${String(n)}`;
const comment=(n:number):string=>`60000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function actor(n:number):string{return `set local request.jwt.claims='${JSON.stringify({sub:user(n),role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,session_id:session(n),amr:[{method:'oauth'}],app_metadata:{provider:'github',providers:['github']}})}';`;}
function mutate(n:number,operation:'create'|'edit'|'delete',id:number,request:number,revision=0,parent:number|null=null,body='Concurrent plain feedback'):string{
 const input={action:operation,projectId:project,commentId:comment(id),requestId:`70000000-0000-4000-8000-${String(request).padStart(12,'0')}`,expectedRevision:revision,
  ...(operation!=='delete'?{body,makerUsername:null}:{}),...(operation==='create'?{parentId:parent===null?null:comment(parent)}:{})};
 return `${actor(n)}select public.mutate_comment('${JSON.stringify(input).replaceAll("'","''")}'::jsonb);`;
}
function assert(value:boolean,message:string):asserts value{if(!value)throw new Error(message);}
async function witness(options:CommentChecks,name:string,event:string):Promise<void>{const deadline=Date.now()+8000;while(Date.now()<deadline){if(options.sql(`select exists(select 1 from pg_stat_activity where application_name='${name}' and ${event});`).trim()==='t')return;await setTimeout(30);}throw new Error('Comment lock witness missing.');}
function rejectedWith(result:PromiseSettledResult<string>|undefined,message:string):boolean{return result?.status==='rejected'&&result.reason instanceof Error&&'stderr'in result.reason&&typeof result.reason.stderr==='string'&&result.reason.stderr.includes(message);}
export async function runCommentChecks(options:CommentChecks):Promise<void>{
 assert(options.sql('select (select count(*) from auth.users)+(select count(*) from private.projects)+(select count(*) from private.comments);').trim()==='0','Comment concurrency requires empty guarded synthetic fixtures.');
 try{
  for(const n of [1,2,3])options.sql(`begin;insert into auth.users(id,raw_app_meta_data)values('${user(n)}','{"provider":"github","providers":["github"]}');
   insert into auth.identities(id,user_id,provider,provider_id,identity_data)values(gen_random_uuid(),'${user(n)}','github','${github(n)}','{"sub":"${github(n)}","user_name":"fixture-comment-${String(n)}"}');
   insert into auth.sessions(id,user_id,aal)values('${session(n)}','${user(n)}','aal1');${actor(n)}select public.activate_github_account();commit;`);
  options.sql(`insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,live_url,repository_url,repository_key,demo_key,first_published_at)values('${project}','${user(1)}','${github(1)}',decode('8601','hex'),'published','Concurrent comments','https://demo.example.com/comments','https://github.com/fixture/comments',decode('8601','hex'),decode('8601','hex'),clock_timestamp());`);
  const create=`begin;${mutate(2,'create',8601,8601,0,null,'@fixture-comment-1 repeated @fixture-comment-1')}commit;`;
  await Promise.all([options.parallelSql(create),options.parallelSql(create)]);
  assert(options.sql('select count(*) from private.comments;').trim()==='1','Concurrent retry created duplicate comments.');
  assert(options.sql('select count(*) from private.comment_events;').trim()==='1','Concurrent retry created duplicate events.');
  assert(options.sql('select count(*) from private.comment_event_mentions;').trim()==='1','Concurrent duplicate mention created multiple recipient edges.');
  assert(options.sql('select count(*) from private.notifications;').trim()==='1','Concurrent retry or overlapping notice reasons duplicated delivery.');
  assert(options.sql("select reasons::text from private.notifications;").trim()==='{feedback,mention}','Concurrent feedback mention lost a reason.');
  const reads=await Promise.all([1,2].map(()=>options.parallelSql(`begin;${actor(1)}select public.mark_notice_read((select id from private.notifications limit 1));commit;`)));
  assert(reads.length===2&&options.sql('select count(*) from private.notifications where read_at is not null;').trim()==='1','Concurrent mark-read did not converge.');
  const edits=await Promise.allSettled([8602,8603].map(id=>options.parallelSql(`begin;${mutate(2,'edit',8601,id,0,null,'Edited '+String(id))}commit;`)));
  assert(edits.filter(result=>result.status==='fulfilled').length===1&&edits.some(result=>rejectedWith(result,'Feedback changed')),'Competing edits did not produce exactly one revision conflict.');
  const saved=options.sql(`select body from private.comments where id='${comment(8601)}';`);options.sql(create);
  assert(options.sql(`select body from private.comments where id='${comment(8601)}';`)===saved,'Delayed create replay replaced an edited body.');
  const deleting=options.parallelSql(`set application_name='tryit-comment-delete-first';begin;${mutate(2,'delete',8601,8604,1)}select pg_sleep(0.8);commit;`);
  await witness(options,'tryit-comment-delete-first',"wait_event='PgSleep'");
  const reply=options.parallelSql(`set application_name='tryit-comment-reply-wait';begin;${mutate(3,'create',8602,8605,0,8601)}commit;`);const replying=Promise.allSettled([reply]);
  await witness(options,'tryit-comment-reply-wait',"wait_event_type='Lock'");await deleting;
  assert(rejectedWith((await replying)[0],'parent is unavailable'),'Delete-first admitted a reply to a deleted parent.');
  options.sql(`begin;${mutate(2,'create',8603,8606)}commit;`);
  const replyFirst=options.parallelSql(`set application_name='tryit-comment-reply-first';begin;${mutate(3,'create',8604,8607,0,8603,'Reply before deletion')}select pg_sleep(0.8);commit;`);
  await witness(options,'tryit-comment-reply-first',"wait_event='PgSleep'");
  const deleteLater=options.parallelSql(`set application_name='tryit-comment-delete-wait';begin;${mutate(2,'delete',8603,8608)}commit;`);
  await witness(options,'tryit-comment-delete-wait',"wait_event_type='Lock'");await Promise.all([replyFirst,deleteLater]);
  const page=options.sql(`select public.list_project_comments('{"projectId":"${project}","cursor":null}');`);
  assert(!page.includes('Reply before deletion')&&page.includes('"contributors": 0'),'Deleted root leaked reply text or contributor credit.');
  options.sql("update private.comment_requests set created_at=clock_timestamp()-interval '2 hours';");
  const capped=await Promise.allSettled(Array.from({length:11},(_,n)=>options.parallelSql(`begin;${mutate(2,'create',8700+n,8700+n)}commit;`)));
  assert(capped.filter(result=>result.status==='fulfilled').length===10&&capped.some(result=>rejectedWith(result,'Feedback rate limit')),'Concurrent submission cap was bypassed.');
  options.sql(`begin;${actor(2)}select public.close_own_account('CLOSE');commit;`);
  assert(options.sql(`select count(*) from private.comments where author_id='${user(2)}';`).trim()==='0','Closure retained feedback author IDs.');
  assert(options.sql(`select public.list_project_comments('{"projectId":"${project}","cursor":null}')->>'contributors';`).trim()==='0','Closed parent retained feedback credit.');
  process.stdout.write('Concurrent comments: duplicate request/event/mention dedup, competing edits, delayed create replay, both parent-delete/reply lock orders, ten-of-eleven rate admission and closure visibility passed.\n');
 }finally{
  for(const n of [1,2,3])options.sql(`select private.cleanup_account_data('${user(n)}','${github(n)}');delete from private.account_closures where github_hash=private.identity_hash('${github(n)}');`);
  options.sql(`delete from private.projects where id='${project}';`);
  assert(options.sql('select (select count(*) from private.comments)+(select count(*) from private.comment_events)+(select count(*) from private.comment_requests)+(select count(*) from private.comment_mentions)+(select count(*) from private.comment_event_mentions)+(select count(*) from private.notifications);').trim()==='0','Comment concurrency fixtures escaped cleanup.');
 }
}
