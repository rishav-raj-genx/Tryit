import { createHmac, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { edgeImage, type MediaRuntimeOptions } from './media-storage.ts';
import { isRecord } from '../supabase/functions/_shared/media-contracts.ts';
function assert(value: boolean, message: string): asserts value { if (!value) throw new Error(message); }
const owner='00000000-0000-4000-8000-000000009401';const peer='00000000-0000-4000-8000-000000009402';
const ownerSession='20000000-0000-4000-8000-000000009401';const peerSession='20000000-0000-4000-8000-000000009402';
const restImage='public.ecr.aws/supabase/postgrest:v16.7@sha256:0afce71736e4864fddcfe3c77b8cea5861e62252dba3639dc449ebfea6c643b4';
export async function runRepositoryChecks(options: MediaRuntimeOptions): Promise<void> {
  mkdirSync('/tmp/tryit-4b-evidence', { recursive: true, mode: 0o700 });
  assert(options.sql('select (select count(*) from auth.users)+(select count(*) from private.repository_cache)+(select count(*) from private.repository_jobs);').trim()==='0','Repository checks require empty guarded fixtures.');
  const directory=join(options.root,'.local/repository-runtime');const marker=join(directory,'tryit-generated.json');
  if(existsSync(directory)&&(!existsSync(marker)||readFileSync(marker,'utf8')!=='{"purpose":"tryit-repository-runtime"}\n'))throw new Error('Refuse unmarked repository staging.');
  mkdirSync(directory,{recursive:true});
  writeFileSync(marker,'{"purpose":"tryit-repository-runtime"}\n');
  const shared=join(directory,'functions/_shared');mkdirSync(shared,{recursive:true});mkdirSync(join(directory,'functions/repository-metadata'),{recursive:true});
  for(const name of ['repository-contracts.ts','repository-handler.ts','repository-provider.ts','media-contracts.ts','service-headers.ts'])cpSync(join(options.root,'supabase/functions/_shared',name),join(shared,name));
  cpSync(join(options.root,'supabase/functions/repository-metadata/index.ts'),join(directory,'functions/repository-metadata/index.ts'));
  mkdirSync(join(directory,'fixtures/function'),{recursive:true});mkdirSync(join(directory,'fixtures/provider'),{recursive:true});mkdirSync(join(directory,'main'),{recursive:true});
  const fixture=readFileSync(join(options.root,'scripts/fixtures/repository-function.ts'),'utf8').replace('../../supabase/functions/','../../functions/');
  writeFileSync(join(directory,'fixtures/function/index.ts'),fixture);
  cpSync(join(options.root,'scripts/fixtures/repository-provider.ts'),join(directory,'fixtures/provider/index.ts'));cpSync(join(options.root,'scripts/fixtures/repository-edge-main.ts'),join(directory,'main/index.ts'));
  const secret=randomBytes(32).toString('hex');const started:string[]=[];const files:string[]=[];
  const token=(role:string,subject?:string,session?:string):string=>{
    const input=Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')+'.'+Buffer.from(JSON.stringify({role,aud:'authenticated',exp:Math.floor(Date.now()/1000)+3600,
      ...(subject?{sub:subject,session_id:session,amr:[{method:'oauth'}],app_metadata:{provider:'github',providers:['github']}}:{})})).toString('base64url');
    return input+'.'+createHmac('sha256',secret).update(input).digest('base64url');
  };
  const service=token('service_role');const member=token('authenticated',owner,ownerSession);const other=token('authenticated',peer,peerSession);
  const launch=(name:string,image:string,environment:Readonly<Record<string,string>>,extra:readonly string[],command:readonly string[]=[]):void=>{
    const file=join(options.root,'.local',name+'.env');files.push(file);writeFileSync(file,Object.entries(environment).map(([key,value])=>key+'='+value).join('\n')+'\n',{mode:0o600});
    options.docker(['run','-d','--name',name,'--memory','256m','--cpus','1','--cap-drop','ALL','--security-opt','no-new-privileges','--network','supabase_network_tryit-foundation-test','--env-file',file,...extra,image,...command]);started.push(name);
  };
  const resetAdmission=():void=>{options.sql("update private.repository_accounts set last_admitted=clock_timestamp()-interval '31 seconds',admissions=0,attempts=0;");};
  const age=():void=>{options.sql("update private.repository_cache set checked_at=clock_timestamp()-interval '6 minutes';update private.repository_aliases set checked_at=clock_timestamp()-interval '6 minutes';");resetAdmission();};
  const resetBudget=():void=>{options.sql("update private.repository_budget set active_job=null,lease_until=null,window_start=clock_timestamp(),attempts=0,remaining=null,reset_at=null,blocked_until=null,failures=0,bootstrap_used=false;");};
  const call=async(url:string,credential=member,path='/fixture'):Promise<{readonly status:number;readonly body:unknown}>=>{
    const response=await fetch('http://127.0.0.1:54328'+path,{method:'POST',headers:{origin:'http://127.0.0.1:4173',authorization:'Bearer '+credential,'content-type':'application/json'},body:JSON.stringify({url}),signal:AbortSignal.timeout(18_000)});
    const body:unknown=await response.json();return{status:response.status,body};
  };
  const mode=async(path:string,value:string):Promise<void>=>{const response=await fetch('http://127.0.0.1:54329/__mode',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path,mode:value})});assert(response.ok,'Fixture configuration failed.');};
  const counts=async():Promise<Readonly<Record<string,unknown>>>=>{const response=await fetch('http://127.0.0.1:54329/__counts');const value:unknown=await response.json();assert(isRecord(value),'Invalid provider counts.');return value;};
  let completed=false;
  try {
    options.sql(`begin;insert into auth.users(id,raw_app_meta_data)values('${owner}','{"provider":"github","providers":["github"]}'),('${peer}','{"provider":"github","providers":["github"]}');
      insert into auth.identities(id,user_id,provider,provider_id,identity_data) values('10000000-0000-4000-8000-000000009401','${owner}','github','900000000009401','{"sub":"900000000009401","user_name":"fixture-repository-owner"}'),('10000000-0000-4000-8000-000000009402','${peer}','github','900000000009402','{"sub":"900000000009402","user_name":"fixture-repository-peer"}');
      insert into auth.sessions(id,user_id,aal)values('${ownerSession}','${owner}','aal1'),('${peerSession}','${peer}','aal1');
      set local request.jwt.claims='${JSON.stringify({sub:owner,role:'authenticated',session_id:ownerSession,exp:Math.floor(Date.now()/1000)+3600,amr:[{method:'oauth'}],app_metadata:{provider:'github',providers:['github']}})}';select public.activate_github_account();
      set local request.jwt.claims='${JSON.stringify({sub:peer,role:'authenticated',session_id:peerSession,exp:Math.floor(Date.now()/1000)+3600,amr:[{method:'oauth'}],app_metadata:{provider:'github',providers:['github']}})}';select public.activate_github_account();commit;`);
    launch('tryit-repository-rest',restImage,{PGRST_DB_URI:'postgres://authenticator:postgres@supabase_db_tryit-foundation-test:5432/postgres',PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret,PGRST_SERVER_PORT:'3000',PGRST_LOG_LEVEL:'crit'},['-p','127.0.0.1:54327:3000']);
    const mount=['--mount',`type=bind,src=${directory},dst=/work,readonly`];
    launch('tryit-repository-provider',edgeImage,{},['-p','127.0.0.1:54329:9000',...mount],['start','--main-service','/work/fixtures/provider']);
    launch('tryit-repository-edge',edgeImage,{REPOSITORY_REST_URL:'http://tryit-repository-rest:3000',REPOSITORY_ALLOWED_ORIGIN:'http://127.0.0.1:4173',SUPABASE_SERVICE_ROLE_KEY:service},['-p','127.0.0.1:54328:9000',...mount],['start','--main-service','/work/main']);
    for(const port of [54327,54328,54329]){let ready=false;const deadline=Date.now()+20000;while(Date.now()<deadline){try{const response=await fetch(`http://127.0.0.1:${String(port)}/`,{signal:AbortSignal.timeout(1000)});if(response.ok||response.status===404){ready=true;break;}}catch(error:unknown){if(!(error instanceof Error))throw error;}await setTimeout(100);}assert(ready,'Native repository service not ready on port '+String(port)+'.');}
    const parallel=await Promise.all([call('https://github.com/fixture/slow'),call('https://github.com/fixture/slow',other)]);
    writeFileSync('/tmp/tryit-4b-evidence/native-replies.json',JSON.stringify({parallel,providerCounts:await counts(),state:JSON.parse(options.sql("select json_build_object('jobs',(select json_agg(json_build_object('attempts',attempts,'observed',observed,'outcome',outcome)) from private.repository_jobs),'budget',(select json_build_object('attempts',attempts,'remaining',remaining,'bootstrap',bootstrap_used) from private.repository_budget));")) as unknown,errors:await (await fetch('http://127.0.0.1:54329/__errors')).json() as unknown},null,2));
    assert(parallel.every(result=>result.status===200&&isRecord(result.body)&&result.body['status']==='verified'),'Independent Edge workers did not resolve a public repository.');
    assert((await counts())['/repos/fixture/slow']===1,'Concurrent independent workers did not coalesce.');
    assert(options.sql('select attempts from private.repository_budget;').trim()==='1','Coalesced requests charged more than one attempt.');
    age();const conditional=await call('https://github.com/fixture/slow');assert(isRecord(conditional.body)&&conditional.body['status']==='verified','Native 304 did not preserve snapshot.');
    assert((await counts())['/repos/fixture/slow']===2,'Expected one conditional request.');
    age();await mode('/repos/fixture/slow','rate');const limited=await call('https://github.com/fixture/slow');assert(isRecord(limited.body)&&limited.body['status']==='rate_limited','Native secondary quota classification failed.');
    assert(options.sql("select snapshot->>'stars' from private.repository_cache where repository_id='50001';").trim()==='7','Quota failure fabricated zero stars.');
    assert(options.sql("select blocked_until>clock_timestamp()+interval '119 seconds' from private.repository_budget;").trim()==='t','Retry-After not persisted.');
    resetAdmission();const before=JSON.stringify(await counts());await call('https://github.com/fixture/blocked',other);assert(JSON.stringify(await counts())===before,'Cooldown allowed another outbound call.');
    resetBudget();age();await mode('/repos/fixture/slow','private');const hidden=await call('https://github.com/fixture/slow');assert(isRecord(hidden.body)&&hidden.body['snapshot']===null,'Native privacy result leaked snapshot.');
    assert(options.sql("select snapshot is null and suppressed from private.repository_cache where repository_id='50001';").trim()==='t','Native privacy did not suppress stored metadata.');
    resetAdmission();const renamed=await call('https://github.com/fixture/old');assert(isRecord(renamed.body)&&renamed.body['status']==='verified','Safe numeric canonical redirect failed.');
    assert(options.sql("select count(*) from private.repository_aliases where repository_id='50003';").trim()==='2','Canonical aliases do not share numeric identity.');
    age();await mode('/repos/fixture/old','reuse');
    // The canonical numeric response now has a different repository ID.
    await mode('/repositories/50003','reuse');const reused=await call('https://github.com/fixture/old');assert(isRecord(reused.body)&&reused.body['status']==='identity_mismatch','URL reuse inherited repository identity.');
    assert(options.sql("select snapshot is null and suppressed from private.repository_cache where repository_id='50003';").trim()==='t','Identity mismatch retained public snapshot.');
    resetBudget();resetAdmission();const callsBefore=JSON.stringify(await counts());options.sql('update private.repository_budget set attempts=40;');
    const capped=await call('https://github.com/fixture/capped');assert(isRecord(capped.body)&&capped.body['status']==='rate_limited','Global attempt ceiling did not stop request.');assert(JSON.stringify(await counts())===callsBefore,'Global ceiling called provider.');
    const rpc=async(name:string,input:Readonly<Record<string,unknown>>,credential=service):Promise<unknown>=>{
      const response=await fetch('http://127.0.0.1:54327/rpc/'+name,{method:'POST',headers:{authorization:'Bearer '+credential,apikey:service,'content-type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(5000)});
      assert(response.ok,'Native budget RPC failed.');if(response.status===204)return null;const value:unknown=await response.json();return value;
    };
    for(const category of ['total','account']){
      resetBudget();resetAdmission();
      const ticket=await rpc('admit_repository',{input:{url:'https://github.com/fixture/budget-'+category}},member);
      const claimed=await rpc('claim_repository',{ticket_id:ticket});assert(isRecord(claimed)&&typeof claimed['jobId']==='string','Native race has no lease.');
      options.sql("update private.repository_budget set attempts="+(category==='total'?'39':'0')+",remaining=10,reset_at=clock_timestamp()+interval '1 hour',bootstrap_used=true;");
      if(category==='account')options.sql("update private.repository_accounts set attempts=3 where actor='"+owner+"';");
      const reservations=await Promise.all([rpc('reserve_repository_attempt',{job_id:claimed['jobId']}),rpc('reserve_repository_attempt',{job_id:claimed['jobId']})]);
      assert(reservations.filter(value=>value===true).length===1&&reservations.filter(value=>value===false).length===1,'Concurrent '+category+' budget overran its ceiling.');
      await rpc('finish_repository',{job_id:claimed['jobId'],result:{status:'unavailable',snapshot:null,etag:null,resourcePath:'/repos/fixture/budget-'+category}});
    }
    resetBudget();resetAdmission();const invalidProduction=await call('https://evil.example/a/b',member,'/repository-metadata');assert(invalidProduction.status===400,'Unmodified production entrypoint did not reject an invalid URL.');const live=await call('https://github.com/octocat/Hello-World',member,'/repository-metadata');
    const liveVerified=live.status===200&&isRecord(live.body)&&live.body['status']==='verified';
    writeFileSync('/tmp/tryit-4b-evidence/native-live.json',JSON.stringify({productionEntrypoint:true,fixtureTransport:false,liveVerified,status:live.status,result:isRecord(live.body)?live.body['status']??live.body['error']:null},null,2));
    if(liveVerified)assert(options.sql("select snapshot->>'repositoryId' from private.repository_cache where repository_id='1296269';").trim()==='1296269','Production worker returned wrong real public identity.');
    resetAdmission();const denied=await call('https://github.com/fixture/noauth','invented-invalid-token');assert(denied.status===403,'Invalid JWT admitted provider work.');
    const providerCounts=await counts();writeFileSync('/tmp/tryit-4b-evidence/native-proof.json',JSON.stringify({independentWorkers:true,coalescedFetches:1,conditional304:true,quotaCooldown:true,noFakeZero:true,privacySuppression:true,numericRedirect:true,identityMismatch:true,totalBudget:true,concurrentTotalBudget:true,concurrentAccountBudget:true,invalidSessionDenied:true,providerCounts,liveVerified},null,2));
    completed=true;process.stdout.write('Native repositories: independent Edge workers coalesced; real SQL cache/ETag/aliases, conditional 304, privacy/ID suppression, persistent cooldown/total budget and invalid JWT denials passed. Production entrypoint public probe '+(liveVerified?'verified.':'unavailable; hosted O4 remains due 8B.')+'\n');
  } finally {
    if(!completed){const logs=await Promise.allSettled(started.map(name=>options.logs(name)));writeFileSync('/tmp/tryit-4b-evidence/native-error.log',logs.map(value=>value.status==='fulfilled'?value.value:'diagnostic unavailable').join('\n').replaceAll(secret,'[redacted]').replace(/eyJ[A-Za-z0-9_.-]+/g,'[token redacted]').replace(/postgres(?:ql)?:\/\/[^\s]+/g,'[database URL redacted]'));}
    for(const name of started.reverse())options.docker(['rm','-f',name]);for(const file of files)rmSync(file,{force:true});
    options.sql(`begin;delete from private.repository_tickets where actor in ('${owner}','${peer}');delete from private.repository_jobs where actor in ('${owner}','${peer}');delete from private.repository_accounts where actor in ('${owner}','${peer}');delete from private.repository_aliases;delete from private.repository_cache;delete from auth.users where id in ('${owner}','${peer}');delete from public.profiles where github_id in ('900000000009401','900000000009402');commit;`);resetBudget();
  }
}
