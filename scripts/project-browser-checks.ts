import { runOperatingBrowserChecks } from './operating-browser-checks.ts';
import { runModerationRankingBrowserChecks } from './moderation-rankings-browser-checks.ts';
import {runPrivacyBrowserChecks} from './privacy-browser-checks.ts';
import { runRankingBrowserChecks } from './ranking-browser-checks.ts';
import { runRecognitionBrowserChecks } from './recognition-browser-checks.ts';
import {runModerationBrowserChecks} from './moderation-browser-checks.ts';
import {runReportBrowserChecks} from './report-browser-checks.ts';
import { communityRpc, readCommunityFacts, type CommunityFacts } from './community-evidence.ts';
import { chromium, expect } from '@playwright/test';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import {runProjectCloseoutChecks,type JourneyFaults} from './project-closeout-checks.ts';
import { imageFixture } from './media-fixtures.ts';
import { isRecord } from '../supabase/functions/_shared/media-contracts.ts';
interface BrowserChecksOptions {
  readonly sql: (text: string) => string;
  readonly token: string;
  readonly owner: string;
  readonly peerId:string;
  readonly peerToken:string;
  readonly githubId: string;
  readonly root: string;
  readonly cleanupMedia:()=>Promise<void>;
  readonly providerAvailable:(available:boolean)=>Promise<void>;
}
const origin = 'https://abcdefghijklmnopqrst.supabase.co';
export async function runProjectBrowserChecks(options: BrowserChecksOptions): Promise<void> {
  for (const directory of ['/tmp/tryit-3e-evidence', '/tmp/tryit-4c-evidence', '/tmp/tryit-4d-evidence']) mkdirSync(directory, { recursive: true, mode: 0o700 });
  let loseEngagementVote = false;
  let loseCommentReply = false;
  const commentInputs: string[] = [];
  const engagementInputs: string[] = [];
  const execute = promisify(execFile);
  await execute('pnpm', ['exec', 'vite', 'build', '--mode', 'e2e'], { cwd: options.root, env: { ...process.env, VITE_SUPABASE_URL: origin, VITE_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public-test-key' } });
  const server = spawn(process.execPath, ['scripts/serve-pages.ts'], { cwd: options.root, stdio: 'ignore' });
  const definition = options.sql("select pg_get_functiondef('private.verify_project_repository(text,text,uuid,integer)'::regprocedure);");
  const browser = await chromium.launch();
  const counts: Record<string, number> = {};
  const repositoryTrace: {path:string;page:string;status:number;outcome:unknown}[]=[];
  let spoofRepository = true;
  const faults:JourneyFaults={loseReadAfterMutation:false,failOwnRead:false,uploadWait:null,uploadStarted:null};
  try {
    const deadline = Date.now() + 10000;
    let ready = false;
    while (Date.now() < deadline) {
      if (server.exitCode !== null)
        throw new Error('Local fixture server exited.');
      try {
        const response = await fetch('http://127.0.0.1:4173');
        if (response.ok) {
          ready = true;
          break;
        }
      }
      catch (error: unknown) {
        if (!(error instanceof Error))
          throw error;
      }
      await setTimeout(50);
    }
    if (!ready)
      throw new Error('Local fixture server did not start.');
    const owner = await browser.newContext();
    const peer = await browser.newContext();
    const guest = await browser.newContext();
    for (const context of [owner, peer, guest]) {
      await context.route(`${origin}/**`, async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
        if (request.method() === 'OPTIONS') {
          await route.fulfill({ status: 204, headers: cors });
          return;
        }
        const auth = url.pathname.startsWith('/auth/v1/');
        if(auth&&!['/auth/v1/logout','/auth/v1/user'].includes(url.pathname))throw new Error('Unexpected native Auth route.');
        const rest = url.pathname.startsWith('/rest/v1/');
        const media = url.pathname.startsWith('/functions/v1/');
        const storage = url.pathname.startsWith('/storage/v1/');
        if (!rest && !media && !storage && !auth)
          throw new Error('Unexpected native journey request.');
        if(url.pathname.endsWith('/repository-metadata')&&spoofRepository){await route.fulfill({status:200,json:{status:'verified'},headers:cors});return;}
        const suffix = url.pathname.replace(auth ? '/auth/v1' : rest ? '/rest/v1' : media ? '/functions/v1' : '/storage/v1', '');
        const destination = `http://127.0.0.1:${auth ? '54323' : rest ? '54325' : media ? '54326' : '54324'}${suffix}${url.search}`;
        const label=storage?'/storage/v1/checked/'+(url.pathname.endsWith('thumbnail.jpg')?'thumbnail':'display'):url.pathname;
        counts[label] = (counts[label] ?? 0) + 1;
        if(url.pathname.endsWith('/get_own_project')&&faults.failOwnRead){faults.failOwnRead=false;await route.abort('failed');return;}
        if(url.pathname.endsWith('/process-image')){faults.uploadStarted?.();if(faults.uploadWait)await faults.uploadWait;}
        const response = await route.fetch({ url: destination, ...(url.pathname.endsWith('/safety-report')?{headers:{...request.headers(),'x-real-ip':'127.0.0.1'}}:{}) });
        if(response.ok()&&['/get_inbox_unread','/list_inbox','/mark_notice_read','/get_comment_thread','/get_project_rankings'].some(path=>url.pathname.endsWith(path))&&!response.headers()['cache-control']?.includes('no-store'))throw new Error('Public ranking or community pointer response was cacheable.');
        if(url.pathname.endsWith('/mutate_comment')){commentInputs.push(request.postData()??'');if(loseCommentReply&&response.ok()){loseCommentReply=false;await route.abort('failed');return;}}
        if(url.pathname.endsWith('/set_project_vote')&&context===peer){engagementInputs.push(request.postData()??'');if(loseEngagementVote&&response.ok()){loseEngagementVote=false;await route.abort('failed');return;}}
        if(url.pathname.endsWith('/get_project_repository')||url.pathname.endsWith('/repository-metadata')){const body:unknown=await response.json();repositoryTrace.push({path:url.pathname,page:request.frame().page().url(),status:response.status(),outcome:isRecord(body)?body['status']??body['error']:null});}
        if(url.pathname.endsWith('/get_project_repository')&&!response.headers()['cache-control']?.includes('no-store'))throw new Error('Repository metadata response was cacheable.');
        if(url.pathname.endsWith('/mutate_project')&&response.ok()&&faults.loseReadAfterMutation){faults.loseReadAfterMutation=false;faults.failOwnRead=true;}
        if (media && url.pathname.endsWith('/media-access') && request.method() === 'GET' && response.ok()) {
          const body: unknown = await response.json();
          if (!isRecord(body) || typeof body['url'] !== 'string')
            throw new Error('Invalid native signature.');
          const signed = new URL(body['url']);
          if (signed.origin !== 'http://127.0.0.1:54324')
            throw new Error('Unexpected native storage origin.');
          await route.fulfill({ response, json: { ...body, url: origin + '/storage/v1' + signed.pathname + signed.search }, headers: { ...response.headers(), ...cors } });
        }
        else
          await route.fulfill({ response, headers: { ...response.headers(), ...cors } });
      });
    }
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const user = { id: options.owner, aud: 'authenticated', created_at: '2026-12-15T00:00:00Z', app_metadata: { provider: 'github', providers: ['github'] }, user_metadata: {} };
    for(const [context,id,token]of [[owner,options.owner,options.token],[peer,options.peerId,options.peerToken]]as const){await context.addInitScript(session=>{if(!localStorage.getItem('tryit.auth'))localStorage.setItem('tryit.auth',JSON.stringify(session));},{access_token:token,refresh_token:'synthetic-native-refresh',expires_at:exp,expires_in:3600,token_type:'bearer',user:{...user,id}});}
    const page = await owner.newPage();
    const visitor = await peer.newPage();
    await page.goto('http://127.0.0.1:4173/submit?new=1');
    await page.getByLabel('Title', { exact: true }).fill('Native browser project');
    await page.getByLabel('Tagline', { exact: true }).fill('A real local transaction');
    await page.getByLabel('Description', { exact: true }).fill('Synthetic native browser description');
    await page.getByLabel('Tech tags', { exact: true }).fill('ts');
    await page.getByLabel('Live HTTPS URL', { exact: true }).fill('https://demo.example.com/browser-journey');
    await page.getByLabel('GitHub repository URL', { exact: true }).fill('https://github.com/fixture/browser-journey');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page.getByText('Draft saved.', { exact: true })).toBeVisible();
    const id = options.sql("select id from private.projects where title='Native browser project';").trim();
    if (!/^[0-9a-f-]{36}$/.test(id))
      throw new Error('Draft was not persisted.');
    await visitor.goto(`http://127.0.0.1:4173/p/${id}`);
    await expect(visitor.getByRole('heading', { name: 'Project unavailable' })).toBeVisible();
    await visitor.goto(`http://127.0.0.1:4173/p/${id}/edit`);
    await expect(visitor.getByRole('heading',{name:'Project unavailable'})).toBeVisible();
    const sample = imageFixture('png');
    await page.getByLabel('Screenshot file', { exact: true }).setInputFiles({ name: 'fixture.png', mimeType: sample.mime, buffer: Buffer.from(sample.bytes) });
    await page.getByLabel('Screenshot alt text', { exact: true }).fill('Real sanitized native screenshot');
    await page.getByRole('button', { name: 'Upload screenshot', exact: true }).click();
    await expect(page.getByText('Screenshot saved.', { exact: true })).toBeVisible({ timeout: 20000 });
    await page.locator('.image-edit-list .signed-image').first().scrollIntoViewIfNeeded();
    await expect(page.getByRole('img', { name: 'Real sanitized native screenshot', exact: true })).toBeVisible();
    const imageId=options.sql(`select id from private.project_images where project_id='${id}' and status='ready';`).trim();
    const denied=await fetch(`http://127.0.0.1:54326/media-access?imageId=${imageId}&variant=display`,{headers:{Authorization:`Bearer ${options.peerToken}`}});
    if(denied.status!==403)throw new Error('Authenticated peer signed a private draft image.');
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Publish project', exact: true }).click();
    await expect(page.getByText(/Repository verification is unavailable/)).toBeVisible();
    spoofRepository = false;
    await options.providerAvailable(false);
    await page.getByRole('button',{name:'Publish project',exact:true}).click();
    await expect.poll(()=>options.sql("select count(*) from private.repository_jobs where alias='https://github.com/fixture/browser-journey' and outcome='unavailable';").trim(),{timeout:12000}).toBe('1');
    await expect(page.getByText(/Repository verification is unavailable/)).toBeVisible();
    if(options.sql("select state from private.projects where id='"+id+"';").trim()!=='draft')throw new Error('Offline verification published a draft.');
    const offlineReads=counts['/rest/v1/rpc/get_project_repository']??0;
    const offlineRequests=counts['/functions/v1/repository-metadata']??0;
    await page.goto('http://127.0.0.1:4173/');await expect(page.getByRole('link',{name:'Native media fixture',exact:true})).toBeVisible();await expect(page.getByRole('link',{name:'Native browser project',exact:true})).toHaveCount(0);
    if((counts['/rest/v1/rpc/get_project_repository']??0)!==offlineReads||(counts['/functions/v1/repository-metadata']??0)!==offlineRequests)throw new Error('Offline feed fetched repository metadata.');
    await page.goto('http://127.0.0.1:4173/p/'+id+'/edit');await expect(page.getByLabel('Title',{exact:true})).toHaveValue('Native browser project');await page.getByRole('checkbox').check();
    await options.providerAvailable(true);
    // Advance only the isolated fixture's elapsed budget/ticket clocks, never inject evidence.
    options.sql("begin;update private.repository_budget set window_start=clock_timestamp()-interval '2 hours',remaining=null,reset_at=clock_timestamp()-interval '1 second',blocked_until=clock_timestamp()-interval '1 second',bootstrap_used=false;update private.repository_accounts set window_start=clock_timestamp()-interval '2 hours',last_admitted=clock_timestamp()-interval '2 hours';update private.repository_tickets set created_at=clock_timestamp()-interval '16 seconds';commit;");
    const rate=await fetch('http://127.0.0.1:54329/__mode',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path:'/repos/fixture/browser-journey',mode:'rate'})});if(!rate.ok)throw new Error('Quota fixture failed.');
    await page.getByRole('button',{name:'Publish project',exact:true}).click();
    await expect.poll(()=>options.sql("select count(*) from private.repository_jobs where alias='https://github.com/fixture/browser-journey' and outcome='rate_limited';").trim()).toBe('1');
    await expect(page.getByText(/GitHub verification reached its request limit/)).toBeVisible();
    if(options.sql("select state='draft' and first_published_at is null from private.projects where id='"+id+"';").trim()!=='t')throw new Error('Quota failure lost the private draft.');
    if(options.sql("select blocked_until>clock_timestamp()+interval '119 seconds' from private.repository_budget;").trim()!=='t')throw new Error('Quota recovery ignored Retry-After.');
    const quotaCount=await(await fetch('http://127.0.0.1:54329/__counts')).text();
    const retryRequests=counts['/functions/v1/repository-metadata']??0;
    await page.getByRole('button',{name:'Publish project',exact:true}).click();
    await expect.poll(()=>counts['/functions/v1/repository-metadata']??0).toBe(retryRequests+1);await expect(page.getByRole('button',{name:'Publish project',exact:true})).toBeEnabled();await expect(page.getByText(/GitHub verification reached its request limit/)).toBeVisible();
    if(await(await fetch('http://127.0.0.1:54329/__counts')).text()!==quotaCount)throw new Error('Quota retry fetched before cooldown.');
    const publicMode=await fetch('http://127.0.0.1:54329/__mode',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path:'/repos/fixture/browser-journey',mode:'public'})});if(!publicMode.ok)throw new Error('Recovery fixture failed.');
    options.sql("begin;update private.repository_budget set blocked_until=clock_timestamp()-interval '1 second';update private.repository_accounts set last_admitted=clock_timestamp()-interval '31 seconds';update private.repository_tickets set created_at=clock_timestamp()-interval '16 seconds';commit;");
    await page.getByRole('button', { name: 'Publish project', exact: true }).click();
    await expect(page).toHaveURL(`http://127.0.0.1:4173/p/${id}`);
    await expect(page.getByRole('heading', { name: 'Native browser project', exact: true })).toBeVisible();
    await visitor.goto('http://127.0.0.1:4173/?q=Native%20browser&tag=ts');
    await expect(visitor.locator('.project-card')).toHaveCount(1);
    await visitor.getByRole('link', { name: 'Native browser project', exact: true }).click();
    await visitor.locator('.project-gallery .signed-image').first().scrollIntoViewIfNeeded();
    await expect(visitor.getByRole('img', { name: 'Real sanitized native screenshot', exact: true })).toBeVisible();
    await expect(visitor.getByRole('link', { name: 'View on GitHub' })).toHaveAttribute('href', 'https://github.com/fixture/browser-journey');
    mkdirSync('/tmp/tryit-5e-evidence',{recursive:true});
    const samples:{readonly stage:string;readonly raw:CommunityFacts;readonly makerWording:string}[]=[];
    const reconcile=async(stage:string,expected:Omit<CommunityFacts,'firstClickDate'>):Promise<void>=>{
      const raw=readCommunityFacts(options.sql,id);expect({...raw,firstClickDate:undefined}).toEqual({...expected,firstClickDate:undefined});
      await page.bringToFront();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      const metrics=page.getByRole('region',{name:'Project engagement',exact:true});
      await expect(metrics.getByText(String(expected.votes)+(expected.votes===1?' upvote':' upvotes'),{exact:true})).toBeVisible();
      await expect(metrics.getByText(String(expected.feedback)+' distinct feedback '+(expected.feedback===1?'contributor':'contributors'),{exact:true})).toBeVisible();
      await expect(metrics.getByText(String(expected.clicks)+(expected.clicks===1?' account that':' accounts that')+' clicked Try live',{exact:true})).toBeVisible();
      await expect(metrics.getByText(/A click proves neither an external visit nor a signup/)).toBeVisible();
      await expect(metrics.getByText(/Do not add this audience to feedback contributors/)).toBeVisible();
      if(raw.firstClickDate)await expect(metrics.getByText('First eligible click date: '+raw.firstClickDate+'. Latest eligible first-click date: '+raw.firstClickDate+'. Dates use Asia/Kolkata.',{exact:true})).toBeVisible();
      else await expect(metrics.getByText(/^First eligible click date:/)).toHaveCount(0);
      samples.push({stage,raw,makerWording:await metrics.locator('.maker-metrics').innerText()});
      writeFileSync('/tmp/tryit-5e-evidence/reconciliation.json',JSON.stringify(samples,null,2));
    };
    const selfVote=await communityRpc(page,options.token,'set_project_vote',{input:{projectId:id,requestId:crypto.randomUUID(),expectedRevision:0,on:true}});
    if(selfVote.status!==403)throw new Error('Direct native self-vote was not denied.');
    if(options.sql("select count(*) from private.vote_pairs where project_id='"+id+"' and voter_id='"+options.owner+"';").trim()!=='0')throw new Error('Rejected self-vote left pair state.');
    mkdirSync('/tmp/tryit-5b-evidence', {recursive:true});
    await peer.route('https://demo.example.com/**', async route => { await route.fulfill({contentType:'text/html',body:'<h1>Synthetic external demo</h1>'}); });
    await expect(visitor.getByRole('button',{name:'Upvote',exact:true})).toBeEnabled();
    await visitor.setViewportSize({width:320,height:900});
    for(let n=0;n<3;n+=1){const opening=visitor.waitForEvent('popup');await visitor.getByRole('link',{name:/Try live/}).click();const demo=await opening;await expect(demo.getByRole('heading',{name:'Synthetic external demo'})).toBeVisible();await demo.close();await visitor.bringToFront();}
    await expect.poll(()=>options.sql("select count(*) from private.try_clicks where project_id='"+id+"';").trim()).toBe('1');
    await reconcile('zero-vote-demo-return',{votes:0,clicks:1,feedback:0,visibleComments:0,noticeRows:0});
    await visitor.bringToFront();
    loseEngagementVote=true;
    await visitor.getByRole('button',{name:'Upvote',exact:true}).click();
    await expect(visitor.getByRole('button',{name:'Retry same vote'})).toBeVisible();
    await expect(visitor.getByText('1 upvote',{exact:true})).toBeVisible();
    await visitor.getByRole('button',{name:'Retry same vote'}).click();
    await expect(visitor.getByRole('button',{name:'Undo upvote',exact:true})).toBeEnabled();
    await expect(visitor.getByRole('status').filter({hasText:'1 upvote. Your vote is on.'})).toBeVisible();
    await expect.poll(()=>engagementInputs.length).toBe(2);
    writeFileSync('/tmp/tryit-5b-evidence/native-vote-inputs.json',JSON.stringify(engagementInputs.map(value=>JSON.parse(value) as unknown),null,2));
    if(engagementInputs.length!==2||engagementInputs[0]!==engagementInputs[1])throw new Error('Native lost-response retry changed vote input.');
    await visitor.getByRole('button',{name:'Undo upvote',exact:true}).click();
    await expect(visitor.getByText('0 upvotes',{exact:true})).toBeVisible();
    await visitor.getByRole('button',{name:'Upvote',exact:true}).click();
    await expect(visitor.getByText('1 upvote',{exact:true})).toBeVisible();
    const history=options.sql("select count(*)||':'||count(*)filter(where removed_at is null) from private.vote_intervals where project_id='"+id+"';").trim();
    if(history!=='2:1')throw new Error('Native UI undo/recast lost interval history.');
    await expect.poll(()=>options.sql("select count(*) from private.try_clicks where project_id='"+id+"';").trim()).toBe('1');
    await page.bringToFront();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await expect(page.getByText('1 account that clicked Try live',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Upvote',exact:true})).toBeDisabled();
    for(const width of [320,1440]){await page.setViewportSize({width,height:1000});await page.screenshot({path:'/tmp/tryit-5b-evidence/native-maker-'+String(width)+'.png',fullPage:true});if(!await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))throw new Error('Native engagement overflow.');}
    writeFileSync('/tmp/tryit-5b-evidence/native-engagement.json',JSON.stringify({trustedPublishedProject:true,lostResponseAfterCommit:true,identicalRetry:true,historyIntervals:2,openIntervals:1,peerClicks:3,distinctClickFacts:1,ownerMetricsPrivate:true,ownerSelfVoteDisabled:true},null,2));
    process.stdout.write('Native engagement UI: real SQL commit/lost-response identical retry, undo/recast history, three direct demo clicks=one first fact, owner-only count/dates and self-vote denial passed.\n');
    await reconcile('three-peer-clicks',{votes:1,clicks:1,feedback:0,visibleComments:0,noticeRows:0});
    mkdirSync('/tmp/tryit-5c-evidence',{recursive:true});
    await visitor.bringToFront();await visitor.evaluate(()=>window.dispatchEvent(new Event('focus')));
    const nativeFeedback='@nisha the timetable overlaps on my phone at 320 px. <script>window.nativeFeedbackXss=true</script> @missing-native-user';
    const feedbackField=visitor.getByLabel('Your feedback',{exact:true});await expect(feedbackField).toBeVisible();await feedbackField.fill(nativeFeedback);
    await visitor.getByRole('button',{name:'Tag maker @nisha',exact:true}).click();
    const submittedFeedback=await feedbackField.inputValue();const storedFeedback=submittedFeedback.trim();
    loseCommentReply=true;
    await visitor.getByRole('button',{name:'Post feedback',exact:true}).click();
    await expect(visitor.getByRole('button',{name:'Retry same feedback submission'})).toBeVisible();
    await expect(feedbackField).toHaveValue(submittedFeedback);
    await visitor.getByRole('button',{name:'Retry same feedback submission'}).click();
    await expect(feedbackField).toHaveValue('');await expect.poll(()=>commentInputs.length).toBe(2);
    if(commentInputs[0]!==commentInputs[1])throw new Error('Native feedback retry changed its mutation.');
    await expect(visitor.getByText(storedFeedback,{exact:true})).toBeVisible();
    if(await visitor.evaluate(()=>'nativeFeedbackXss'in window))throw new Error('Feedback HTML executed.');
    const firstComment=options.sql("select id from private.comments where project_id='"+id+"' and parent_id is null;").trim();
    await expect(visitor.locator('#comment-'+firstComment).locator('.metric-definition')).not.toContainText('edited');
    if(options.sql("select count(*) from private.comment_events where comment_id='"+firstComment+"';").trim()!=='1')throw new Error('Native retry duplicated feedback event.');
    if(options.sql("select count(*) from private.comment_event_mentions m join private.comment_events e on e.id=m.event_id where e.comment_id='"+firstComment+"';").trim()!=='1')throw new Error('Native maker tag did not resolve exactly one registered recipient.');
    mkdirSync('/tmp/tryit-5d-evidence',{recursive:true});
    const noticeRow=options.sql("select id from private.notifications where event_id in(select id from private.comment_events where comment_id='"+firstComment+"');").trim();
    if(!/^[0-9a-f-]{36}$/.test(noticeRow)||options.sql("select reasons::text from private.notifications where id='"+noticeRow+"';").trim()!=='{feedback,mention}')throw new Error('Native retry did not create one merged notice.');
    await reconcile('product-feedback-exact-retry',{votes:1,clicks:1,feedback:1,visibleComments:1,noticeRows:1});
    const otherInbox=await communityRpc(visitor,options.peerToken,'list_inbox',{input:{cursor:null}});
    if(otherInbox.status!==200||!isRecord(otherInbox.value)||!Array.isArray(otherInbox.value['items'])||otherInbox.value['items'].length!==0)throw new Error('Peer could read maker notice.');
    const forgedInbox=await communityRpc(visitor,options.peerToken,'list_inbox',{input:{cursor:null,recipientId:options.owner}});
    if(forgedInbox.status!==400)throw new Error('Forged inbox recipient was accepted.');
    await page.bringToFront();await page.getByRole('link',{name:/^Inbox/}).click();
    await expect(page.getByRole('link',{name:'Open thread in Native browser project',exact:true})).toHaveCount(1);
    await expect(page.getByText(storedFeedback,{exact:true})).toHaveCount(0);
    const stolen=await visitor.evaluate(async({origin,token,id})=>{const response=await fetch(origin+'/rest/v1/rpc/mark_notice_read',{method:'POST',headers:{apikey:'synthetic-public-test-key',Authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({notice_id:id})});return response.status;},{origin,token:options.peerToken,id:noticeRow});
    if(stolen!==403)throw new Error('Native direct cross-account mark-read was not denied.');
    await page.getByRole('button',{name:'Mark read',exact:true}).click();await expect(page.getByRole('status')).toContainText('0 unread notices');
    for(const width of [320,1440]){await page.setViewportSize({width,height:1000});await page.screenshot({path:'/tmp/tryit-5d-evidence/native-inbox-'+String(width)+'.png',fullPage:true});if(!await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))throw new Error('Native inbox overflow.');}
    await page.getByRole('link',{name:'Open thread in Native browser project',exact:true}).click();await expect(page.locator('#comment-'+firstComment)).toBeFocused();await page.getByRole('link',{name:'All feedback',exact:true}).click();
    await visitor.bringToFront();
    const secondFeedback='Second native feedback from the same peer';
    await feedbackField.fill(secondFeedback);await visitor.getByRole('button',{name:'Post feedback',exact:true}).click();
    await expect(visitor.getByText(secondFeedback,{exact:true})).toBeVisible();
    await expect(visitor.getByText('1 distinct feedback contributor',{exact:true})).toBeVisible();
    await page.bringToFront();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await reconcile('two-comments-one-peer',{votes:1,clicks:1,feedback:1,visibleComments:2,noticeRows:2});
    const makerAnswer='Native maker answer @fixture-native-peer @fixture-native-peer';
    const makerThread=page.locator('.feedback-threads > li').filter({has:page.getByText(storedFeedback,{exact:true})});
    await makerThread.getByRole('button',{name:'Reply to feedback',exact:true}).click();
    await page.getByLabel('Reply to feedback',{exact:true}).fill(makerAnswer);
    const beforeReply=commentInputs.length;await page.locator('form.feedback-form').evaluate(form=>{if(!(form instanceof HTMLFormElement))throw new Error('Expected form');form.requestSubmit();form.requestSubmit();});await expect.poll(()=>commentInputs.length).toBe(beforeReply+1);try{await expect(page.getByText(makerAnswer,{exact:true})).toBeVisible();}catch(error:unknown){writeFileSync('/tmp/tryit-5d-evidence/reply-failure.json',JSON.stringify({alerts:await page.getByRole('alert').allTextContents(),facts:options.sql("select json_agg(json_build_object('id',id,'parent',parent_id,'body',body,'state',state)) from private.comments where project_id='"+id+"';")},null,2));throw error;}
    await expect(page.getByText('1 distinct feedback contributor',{exact:true})).toBeVisible();
    await reconcile('maker-reply-repeated-mention-double-submit',{votes:1,clicks:1,feedback:1,visibleComments:3,noticeRows:3});
    if(options.sql("select count(*)||':'||min(n.reasons::text) from private.notifications n join private.comment_events e on e.id=n.event_id where e.project_id='"+id+"' and n.recipient_id='"+options.peerId+"';").trim()!=='1:{mention,reply}')throw new Error('Repeated reply mention did not merge into one recipient notice.');
    await visitor.bringToFront();await visitor.getByRole('link',{name:/^Inbox/}).click();await expect(visitor.getByRole('link',{name:'Open thread in Native browser project',exact:true})).toBeVisible();
    await visitor.getByRole('link',{name:'Open thread in Native browser project',exact:true}).click();await expect(visitor.getByText(makerAnswer,{exact:true})).toBeVisible();await visitor.getByRole('link',{name:'All feedback',exact:true}).click();
    writeFileSync('/tmp/tryit-5d-evidence/native-notifications.json',JSON.stringify({independentSessions:2,actualTransactionalNotice:true,retryOneNotice:true,mergedFeedbackMention:true,crossAccountMarkDenied:true,recipientMarkRead:true,pointerWithoutSnippet:true,directRootAndReplyThread:true,demoReturnAndFeedbackFailureRetry:true,narrowAndWide:true},null,2));
    process.stdout.write('Native notices: two independent sessions, real merged delivery, exact retry deduplication, recipient-only mark/read, pointer thread focus and demo return/failed feedback recovery passed.\n');
    const peerThread=visitor.locator('.feedback-threads > li').filter({has:visitor.getByText(secondFeedback,{exact:true})});
    await peerThread.getByRole('button',{name:'Edit feedback',exact:true}).click();await visitor.getByLabel('Edit your feedback',{exact:true}).fill('Native peer edited feedback');
    await visitor.getByRole('button',{name:'Save feedback edit',exact:true}).click();await expect(visitor.getByText('Native peer edited feedback',{exact:true})).toBeVisible();await expect(visitor.locator('.feedback-threads > li').filter({has:visitor.getByText('Native peer edited feedback',{exact:true})}).locator('.feedback-item > .metric-definition')).toContainText('edited');
    await reconcile('author-edit',{votes:1,clicks:1,feedback:1,visibleComments:3,noticeRows:3});
    options.sql("update private.accounts set status='suspended' where auth_user_id='"+options.peerId+"';");
    try{await reconcile('peer-restricted',{votes:0,clicks:0,feedback:0,visibleComments:0,noticeRows:3});}finally{options.sql("update private.accounts set status='active' where auth_user_id='"+options.peerId+"';");}
    await reconcile('peer-restored',{votes:1,clicks:1,feedback:1,visibleComments:3,noticeRows:3});
    await visitor.bringToFront();await visitor.evaluate(()=>window.dispatchEvent(new Event('focus')));
    for(const width of [320,1440]){await visitor.setViewportSize({width,height:1000});await expect(visitor.getByText('Native peer edited feedback',{exact:true})).toBeVisible();const feedbackRegion=visitor.getByRole('region',{name:'Project feedback',exact:true});await expect(feedbackRegion).toBeVisible();await feedbackRegion.screenshot({path:'/tmp/tryit-5e-evidence/product-feedback-'+String(width)+'.png'});await visitor.screenshot({path:'/tmp/tryit-5c-evidence/native-comments-'+String(width)+'.png',fullPage:true});if(!await visitor.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))throw new Error('Native feedback overflow.');}
    const originalThread=visitor.locator('.feedback-threads > li').filter({has:visitor.getByText(storedFeedback,{exact:true})});
    await originalThread.getByRole('button',{name:'Delete feedback',exact:true}).click();await visitor.getByRole('button',{name:'Confirm delete feedback',exact:true}).click();await expect(visitor.getByText(makerAnswer,{exact:true})).toHaveCount(0);
    await reconcile('removed-root',{votes:1,clicks:1,feedback:1,visibleComments:1,noticeRows:3});
    await visitor.bringToFront();
    const remainingThread=visitor.locator('.feedback-threads > li').filter({has:visitor.getByText('Native peer edited feedback',{exact:true})});
    await remainingThread.getByRole('button',{name:'Delete feedback',exact:true}).click();await visitor.getByRole('button',{name:'Confirm delete feedback',exact:true}).click();
    await expect(visitor.getByText('0 distinct feedback contributors',{exact:true})).toBeVisible();
    if(options.sql("select private.feedback_contributors('"+id+"');").trim()!=='0')throw new Error('Native contributor total disagreed with raw eligible feedback.');
    writeFileSync('/tmp/tryit-5c-evidence/native-comments.json',JSON.stringify({trustedPublishedTarget:true,lostResponseAfterCommit:true,identicalRetry:true,oneEventOnRetry:true,makerTagStableRecipient:true,unknownNameUnresolved:true,twoPeerCommentsOneContributor:true,makerReplyAddsZero:true,authorEditDelete:true,deletedParentHidesReply:true,remainingContributors:0},null,2));
    process.stdout.write('Native comments UI: actual SQL commit/lost-response exact retry, plain-text maker tag/unknown name, two peer comments=one contributor, maker reply, author edit/delete and deleted-parent suppression passed.\n');
    await reconcile('all-peer-feedback-deleted',{votes:1,clicks:1,feedback:0,visibleComments:0,noticeRows:3});
    writeFileSync('/tmp/tryit-5e-evidence/native-product.json',JSON.stringify({independentSessions:2,maker:'Nisha',trustedGithubUsername:'nisha',directSelfVoteDenied:true,crossAccountInboxEmpty:true,forgedRecipientDenied:true,repeatedReplyMentionOneNotice:true,doubleReplySubmitOneEvent:true,accurateEditedLabels:true,rawReconciliationSamples:samples.length},null,2));
    process.stdout.write('E5 Product: Nisha/peer sessions, direct self-vote and forged/cross-account inbox denials, repeated reply mention/double-submit dedup and raw fact/UI/date/wording reconciliations passed.\n');
    await runReportBrowserChecks({sql:options.sql,owner:page,peer:visitor,peerContext:peer,guestContext:guest,project:id,ownerId:options.owner,peerToken:options.peerToken,ownerToken:options.token});
    await runModerationBrowserChecks({sql:options.sql,ownerContext:owner,peerContext:peer,ownerId:options.owner,peerId:options.peerId,ownerToken:options.token,peerToken:options.peerToken,project:id});
    await runRankingBrowserChecks({ guest, project: id, voter: options.peerId, sql: options.sql });
    await runRecognitionBrowserChecks({ guest, owner, ownerId: options.owner, ownerToken: options.token, peerId: options.peerId, peerToken: options.peerToken, githubId: options.githubId, sql: options.sql });
    await runModerationRankingBrowserChecks({ guest, owner, peer, ownerId: options.owner, peerId: options.peerId, peerToken: options.peerToken, githubId: options.githubId, sql: options.sql });
    await visitor.bringToFront();
    const evidence = '/tmp/tryit-3e-evidence';
    mkdirSync(evidence, { recursive: true });
    await visitor.setViewportSize({ width: 390, height: 844 });
    await visitor.screenshot({ path: evidence + '/native-detail-390.png', fullPage: true });
    await visitor.getByRole('link', { name: '← Back to projects' }).click();
    await expect(visitor).toHaveURL('http://127.0.0.1:4173/?q=Native%20browser&tag=ts');
    await expect(visitor.getByRole('link',{name:'Native browser project',exact:true})).toBeVisible();
    await visitor.screenshot({ path: evidence + '/native-feed-390.png', fullPage: true });
    await visitor.goto(`http://127.0.0.1:4173/u/${options.githubId}`);
    await expect(visitor.getByRole('link',{name:'Native browser project',exact:true})).toBeVisible();
    await visitor.goto('http://127.0.0.1:4173/?q=Native%20browser&tag=ts');
    await expect(visitor.locator('.project-card')).toHaveCount(1);
    await page.getByRole('link', { name: 'Edit project', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.getByLabel('Title',{exact:true})).toHaveValue('Native browser project');
    await page.screenshot({ path: evidence + '/native-editor-1440.png', fullPage: true });
    await page.getByRole('button', { name: 'Withdraw listing', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm withdrawal', exact: true }).click();
    await expect(page).toHaveURL('http://127.0.0.1:4173/submit');
    await visitor.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(visitor.locator('.project-card')).toHaveCount(0);
    await visitor.goto(`http://127.0.0.1:4173/u/${options.githubId}`);
    await expect(visitor.getByRole('heading', { name: 'Projects by this maker' })).toBeVisible();
    await expect(visitor.getByRole('link',{name:'Native browser project',exact:true})).toHaveCount(0);
    await expect(visitor.getByRole('link',{name:'Native media fixture',exact:true})).toBeVisible();
    await visitor.goto(`http://127.0.0.1:4173/p/${id}`);
    await expect(visitor.getByRole('heading', { name: 'Project unavailable' })).toBeVisible();
    await runProjectCloseoutChecks({sql:options.sql,owner,peer,projectId:id,githubId:options.githubId,peerToken:options.peerToken,faults,evidence});
    const repositoryTarget=options.sql("select id from private.projects where owner_id='"+options.owner+"' and title='Image free closeout';").trim();
    const publication=options.sql("select first_published_at from private.projects where id='"+repositoryTarget+"';");
    const projectOwner=options.sql("select owner_id from private.projects where id='"+repositoryTarget+"';");
    for(const [mode,canonical]of [['rename','fixture/Renamed'],['transfer','Moved/Renamed']]as const){
      for(const path of ['/repos/fixture/image-free-closeout','/repositories/99802']){const changed=await fetch('http://127.0.0.1:54329/__mode',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path,mode})});if(!changed.ok)throw new Error('Canonical change fixture failed.');}
      options.sql("begin;update private.repository_cache set checked_at=clock_timestamp()-interval '25 hours',last_attempt_at=clock_timestamp()-interval '25 hours' where repository_id='99802';update private.repository_aliases set checked_at=clock_timestamp()-interval '25 hours' where repository_id='99802';update private.projects set repository_refresh_requested_at=null where id='"+repositoryTarget+"';update private.repository_tickets set expires_at=clock_timestamp()-interval '1 second' where project_id='"+repositoryTarget+"' and purpose='refresh';update private.repository_accounts set window_start=clock_timestamp()-interval '2 hours',last_admitted=clock_timestamp()-interval '31 seconds';commit;");
      const detail=await peer.newPage();await detail.setViewportSize({width:390,height:844});await detail.goto('http://127.0.0.1:4173/p/'+repositoryTarget);
      try{await expect(detail.getByRole('link',{name:'View on GitHub',exact:true})).toHaveAttribute('href','https://github.com/'+canonical);}catch(error:unknown){
        const state=options.sql("select json_build_object('cache',(select json_build_object('name',snapshot->>'fullName','error',last_error,'checked',checked_at,'attempt',last_attempt_at) from private.repository_cache where repository_id='99802'),'jobs',(select json_agg(json_build_object('outcome',outcome,'attempts',attempts,'path',resource_path)) from private.repository_jobs where expected_id='99802'));");
        writeFileSync('/tmp/tryit-4d-evidence/canonical-failure.json',JSON.stringify({mode,state:JSON.parse(state) as unknown,repositoryTrace,provider:await(await fetch('http://127.0.0.1:54329/__counts')).json() as unknown},null,2));await detail.screenshot({path:'/tmp/tryit-4d-evidence/canonical-failure.png',fullPage:true});throw error;
      }
      await expect(detail.getByText('0',{exact:true})).toBeVisible();await expect(detail.getByText('Fork',{exact:true})).toBeVisible();await expect(detail.getByText('Archived',{exact:true})).toBeVisible();
      if(options.sql("select repository_id='99802' and not repository_review_required from private.projects where id='"+repositoryTarget+"';").trim()!=='t'||options.sql("select owner_id from private.projects where id='"+repositoryTarget+"';")!==projectOwner||options.sql("select first_published_at from private.projects where id='"+repositoryTarget+"';")!==publication)throw new Error('Canonical rename/transfer moved project identity or history.');
      await detail.screenshot({path:'/tmp/tryit-4d-evidence/native-'+mode+'-390.png',fullPage:true});await detail.close();
    }
    const originalSnapshot=options.sql("select snapshot::text from private.repository_cache where repository_id='99802';").replaceAll("'","''");
    // Each replay represents an isolated later-day fixture; no user can clear review this way.
    for(let replay=0;replay<4;replay+=1){
      options.sql("update private.repository_cache set snapshot='"+originalSnapshot+"'::jsonb,suppressed=false,last_error=null where repository_id='99802';update private.projects set repository_review_required=false,repository_refresh_requested_at=null where id='"+repositoryTarget+"';update private.repository_aliases set status='verified' where repository_id='99802';delete from private.repository_tickets where project_id='"+repositoryTarget+"' and purpose='refresh';update private.repository_accounts set window_start=clock_timestamp()-interval '2 hours';");
      options.sql("update private.repository_cache set checked_at=clock_timestamp()-interval '25 hours',last_attempt_at=clock_timestamp()-interval '25 hours' where repository_id='99802';update private.repository_aliases set checked_at=clock_timestamp()-interval '25 hours' where repository_id='99802';update private.repository_accounts set last_admitted=clock_timestamp()-interval '31 seconds';");
      const configured=await fetch('http://127.0.0.1:54329/__mode',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path:'/repos/fixture/image-free-closeout',mode:'reuse'})});
      if(!configured.ok)throw new Error('Native repository fixture could not be configured.');
      const review=await peer.newPage();await review.setViewportSize({width:390,height:844});await review.goto('http://127.0.0.1:4173/p/'+repositoryTarget);
      try{await expect(review.getByText(/Repository identity changed/)).toBeVisible();}catch(error:unknown){
        const state=options.sql("select json_build_object('project',(select json_build_object('review',repository_review_required,'id',repository_id,'revision',revision,'requested',repository_refresh_requested_at) from private.projects where id='"+repositoryTarget+"'),'cache',(select json_build_object('suppressed',suppressed,'error',last_error,'checked',checked_at,'attempt',last_attempt_at) from private.repository_cache where repository_id='99802'),'tickets',(select json_agg(json_build_object('purpose',purpose,'revision',project_revision,'expected',expected_repository_id,'job',job_id)) from private.repository_tickets where project_id='"+repositoryTarget+"'),'jobs',(select json_agg(json_build_object('status',status,'outcome',outcome,'attempts',attempts,'expected',expected_id)) from private.repository_jobs where alias='https://github.com/fixture/image-free-closeout'));");
        writeFileSync('/tmp/tryit-4c-evidence/refresh-failure.json',JSON.stringify({state:JSON.parse(state) as unknown,panel:await review.locator('.repository-panel').innerText(),provider:await(await fetch('http://127.0.0.1:54329/__counts')).json() as unknown,repositoryTrace,rpcErrors:await(await fetch('http://127.0.0.1:54329/__errors')).json() as unknown},null,2));
        await review.screenshot({path:'/tmp/tryit-4c-evidence/refresh-failure.png',fullPage:true});throw error;
      }await expect(review.getByRole('link',{name:'View on GitHub',exact:true})).toHaveCount(0);
      if(options.sql("select repository_review_required and repository_id='99802' from private.projects where id='"+repositoryTarget+"';").trim()!=='t')throw new Error('Identity mismatch was not bound to the published project.');
      if(options.sql("select first_published_at from private.projects where id='"+repositoryTarget+"';")!==publication)throw new Error('Metadata refresh changed first publication.');
      await review.screenshot({path:'/tmp/tryit-4c-evidence/native-review-390.png',fullPage:true});
      await review.close();
    }
    writeFileSync('/tmp/tryit-4c-evidence/native-repository-trace.json',JSON.stringify(repositoryTrace,null,2));
    writeFileSync('/tmp/tryit-4d-evidence/native-project-proof.json',JSON.stringify({fakeBrowserVerificationDenied:true,offlineDraftPreserved:true,offlineFeedIsolated:true,quotaDraftPreserved:true,quotaCooldownNoFetch:true,quotaRecovery:true,sameIdRename:true,sameIdTransfer:true,trustedProjectPublication:true,ownerDraftIsolation:true,currentRevision:true,detailRefresh:true,privacyReplays:4,identityReviewSticky:true,reassignedLinkWithheld:true,firstPublicationPreserved:true},null,2));
    writeFileSync(evidence+'/native-http-counts.json',JSON.stringify(counts,null,2));
    await runOperatingBrowserChecks({owner,ownerToken:options.token,sql:options.sql});
    await runPrivacyBrowserChecks({owner,peer,ownerId:options.owner,peerId:options.peerId,ownerToken:options.token,peerToken:options.peerToken,githubId:options.githubId,project:repositoryTarget,sql:options.sql,cleanupMedia:options.cleanupMedia});
    process.stdout.write('Native Chromium journey: real draft/save, peer isolation, checked image upload/sign/read, forged browser verification denied then real local Edge/SQL publish, title/tag feed/detail/back, withdrawal on feed/profile/permalink passed. HTTP request counts: ' + JSON.stringify(counts) + '\n');
  }
  catch(error:unknown){
    writeFileSync('/tmp/tryit-3e-evidence/native-browser-error.txt',error instanceof Error?error.message.replaceAll(options.token,'[token redacted]'):'Unknown native browser error');
    throw error;
  }
  finally {
    try {
      for (const context of browser.contexts())
        await context.unrouteAll({ behavior: 'wait' });
    }
    finally {
      await browser.close();
      server.kill('SIGTERM');
      if (server.exitCode === null)
        await once(server, 'exit');
    }
  }
  if (options.sql("select pg_get_functiondef('private.verify_project_repository(text,text,uuid,integer)'::regprocedure);") !== definition)
    throw new Error('Trusted project verifier changed during native proof.');
}
