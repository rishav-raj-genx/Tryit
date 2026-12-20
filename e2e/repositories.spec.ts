import AxeBuilder from '@axe-core/playwright';
import { test,expect } from './fixtures';
import { project,setupProjects } from './projects-fixture';
import type { RepositoryView } from '../src/features/repositories/contracts';
const row=project(1);
function metadata(status:RepositoryView['status']='verified'):RepositoryView{return{status,snapshot:status==='inaccessible'||status==='identity_mismatch'||status==='unavailable'?null:{repositoryId:'123',canonicalUrl:'https://github.com/Fixture/Renamed',fullName:'Fixture/Renamed',description:'Plain <script>window.repositoryXss=true</script>',language:null,stars:42,pushedAt:null,fork:true,archived:true},checkedAt:status==='inaccessible'||status==='identity_mismatch'?null:status==='stale'?'2026-12-14T00:00:00Z':'2026-12-15T00:00:00Z',nextRefreshAt:'2026-12-16T00:00:00Z',refreshAllowed:false,refreshPending:false};}
test('feed never requests metadata; detail shows canonical facts and accessible labels',async({page,context})=>{
 const fixture=await setupProjects(context,false);fixture.rows.set(row.projectId,row);fixture.metadata.set(row.projectId,metadata());
 await page.goto('/');await expect(page.getByRole('link',{name:row.title,exact:true})).toBeVisible();await expect(page.getByRole('link',{name:/42 GitHub stars · Star on GitHub/})).toHaveAttribute('href','https://github.com/Fixture/Renamed');expect(fixture.repositoryRequests).toHaveLength(0);expect(fixture.repositoryReads).toBe(0);
 for(const width of [320,390,1440]){
  await page.setViewportSize({width,height:900});await page.goto('/p/'+row.projectId);
  await expect(page.getByRole('heading',{name:'Repository',exact:true})).toBeVisible();await expect(page.getByRole('link',{name:'View on GitHub',exact:true})).toHaveAttribute('href','https://github.com/Fixture/Renamed');
  await expect(page.getByText('Fork',{exact:true})).toBeVisible();await expect(page.getByText('Archived',{exact:true})).toBeVisible();await expect(page.getByText('42',{exact:true})).toBeVisible();await expect(page.getByText('Plain <script>window.repositoryXss=true</script>',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>'repositoryXss' in window)).toBe(false);expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/tryit-4c-evidence/metadata-'+test.info().project.name+'-'+String(width)+'.png',fullPage:true});
 }
 expect(fixture.repositoryRequests).toHaveLength(0);
});
test('stale detail refreshes once, keeps known values on failure and enforces the returned gate',async({page,context})=>{
 const fixture=await setupProjects(context);fixture.rows.set(row.projectId,row);fixture.metadata.set(row.projectId,{...metadata('stale'),refreshAllowed:true,nextRefreshAt:'2026-12-14T00:00:00Z'});fixture.refreshView={...metadata('stale'),nextRefreshAt:'2026-12-16T00:00:00Z'};
 await page.goto('/p/'+row.projectId);await expect.poll(()=>fixture.repositoryRequests.length).toBe(1);await expect(page.getByText(/Stale metadata/)).toBeVisible();await expect(page.getByText('42',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Refresh repository',exact:true})).toHaveCount(0);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByRole('heading',{name:'Repository',exact:true})).toBeVisible();expect(fixture.repositoryRequests).toHaveLength(1);
});
for(const status of ['inaccessible','identity_mismatch'] as const){
 test('confirmed '+status+' suppresses all repository facts and the link',async({page,context})=>{
  const fixture=await setupProjects(context);fixture.rows.set(row.projectId,row);fixture.metadata.set(row.projectId,{...metadata('stale'),refreshAllowed:true});fixture.refreshView=metadata(status);
  await page.goto('/p/'+row.projectId);await expect.poll(()=>fixture.repositoryRequests.length).toBe(1);
  await expect(page.getByText(status==='identity_mismatch'?/Repository identity changed/:/Repository unavailable\. Its link/)).toBeVisible();await expect(page.getByRole('link',{name:'View on GitHub',exact:true})).toHaveCount(0);await expect(page.getByText('42',{exact:true})).toHaveCount(0);
 });
}
test('uncertain publication retries the identical mutation without reverifying its old revision',async({page,context})=>{
 const fixture=await setupProjects(context);const draft={...row,state:'draft' as const,revision:0,firstPublishedAt:null};fixture.rows.set(row.projectId,draft);fixture.verifier=true;
 await page.goto('/p/'+row.projectId+'/edit');await expect(page.getByLabel('Title',{exact:true})).toHaveValue(row.title);await page.getByRole('checkbox').check();fixture.lostReply=true;
 await page.getByRole('button',{name:'Publish project',exact:true}).click();await expect(page.getByRole('button',{name:'Retry last request',exact:true})).toBeVisible();expect(fixture.repositoryRequests).toHaveLength(1);
 await page.getByRole('button',{name:'Retry last request',exact:true}).click();await expect(page).toHaveURL('/p/'+row.projectId);expect(fixture.repositoryRequests).toHaveLength(1);expect(fixture.rows.get(row.projectId)?.revision).toBe(1);
});
test('focus revalidation preserves the in-flight privacy result while hiding stale project content',async({page,context})=>{
 const fixture=await setupProjects(context);fixture.rows.set(row.projectId,row);fixture.metadata.set(row.projectId,{...metadata('stale'),refreshAllowed:true});fixture.refreshView=metadata('identity_mismatch');
 let release=():void=>{throw new Error('Missing repository gate.');};fixture.repositoryWait=new Promise<void>(resolve=>{release=resolve;});
 await page.goto('/p/'+row.projectId);await expect.poll(()=>fixture.repositoryRequests.length).toBe(1);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect.poll(()=>fixture.repositoryReads).toBeGreaterThanOrEqual(1);
 release();await expect(page.getByText(/Repository identity changed/)).toBeVisible();await expect(page.getByRole('link',{name:'View on GitHub',exact:true})).toHaveCount(0);expect(fixture.repositoryRequests).toHaveLength(1);
});
test('focus rereads cached privacy decisions without starting another provider check',async({page,context})=>{
 const fixture=await setupProjects(context,false);fixture.rows.set(row.projectId,row);fixture.metadata.set(row.projectId,metadata());
 await page.goto('/p/'+row.projectId);await expect(page.getByRole('link',{name:'View on GitHub',exact:true})).toBeVisible();
 const reads=fixture.repositoryReads;fixture.metadata.set(row.projectId,metadata('inaccessible'));
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(page.getByText(/Repository unavailable\. Its link/)).toBeVisible();await expect(page.getByRole('link',{name:'View on GitHub',exact:true})).toHaveCount(0);await expect.poll(()=>fixture.repositoryReads).toBeGreaterThan(reads);expect(fixture.repositoryRequests).toHaveLength(0);
});

test('a detail opened during another refresh rereads cache without a provider request',async({page,context})=>{
 const fixture=await setupProjects(context);fixture.rows.set(row.projectId,row);fixture.metadata.set(row.projectId,{...metadata('stale'),refreshPending:true});
 await page.goto('/p/'+row.projectId);await expect(page.getByText('Checking GitHub…',{exact:true})).toBeVisible();
 fixture.metadata.set(row.projectId,metadata('identity_mismatch'));
 await expect(page.getByText(/Repository identity changed/)).toBeVisible();await expect(page.getByRole('link',{name:'View on GitHub',exact:true})).toHaveCount(0);expect(fixture.repositoryRequests).toHaveLength(0);expect(fixture.repositoryReads).toBeLessThanOrEqual(7);
});

test('an abandoned shared refresh stops progress after its read cap and permits cache-only retry',async({page,context})=>{
 const fixture=await setupProjects(context);fixture.rows.set(row.projectId,row);fixture.metadata.set(row.projectId,{...metadata('stale'),refreshPending:true});
 await page.clock.install();await page.goto('/p/'+row.projectId);await expect(page.getByText('Checking GitHub…',{exact:true})).toBeVisible();
 for(let poll=0;poll<6;poll+=1){const value=metadata('stale');fixture.metadata.set(row.projectId,{...value,snapshot:value.snapshot?{...value.snapshot,stars:43+poll}:null,refreshPending:true});await page.clock.runFor(2000);await expect(page.getByText(String(43+poll),{exact:true})).toBeVisible();}
 const reads=fixture.repositoryReads;await page.clock.runFor(30000);expect(fixture.repositoryReads).toBe(reads);expect(fixture.repositoryRequests).toHaveLength(0);
 await expect(page.getByText('Checking GitHub…',{exact:true})).toHaveCount(0);await expect(page.getByText(/Refresh could not be confirmed/)).toBeVisible();await expect(page.getByText('48',{exact:true})).toBeVisible();
 for(const width of [320,1440]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);await page.screenshot({path:'/tmp/tryit-4d-evidence/pending-'+test.info().project.name+'-'+String(width)+'.png',fullPage:true});}
 fixture.metadata.set(row.projectId,metadata('identity_mismatch'));await page.getByRole('button',{name:'Retry metadata',exact:true}).click();await expect(page.getByText(/Repository identity changed/)).toBeVisible();expect(fixture.repositoryRequests).toHaveLength(0);await expect(page.getByRole('link',{name:'View on GitHub',exact:true})).toHaveCount(0);
});

test('a refresh admission lost to another page follows its pending cache result',async({page,context})=>{
 const fixture=await setupProjects(context);fixture.rows.set(row.projectId,row);fixture.metadata.set(row.projectId,{...metadata('stale'),refreshAllowed:true});fixture.refreshView={...metadata('stale'),refreshPending:true};fixture.repositoryNotDue=true;
 await page.goto('/p/'+row.projectId);
 await expect(page.getByText(/Refresh available after/)).toBeVisible();
 await expect(page.getByText('Checking GitHub…', { exact: true })).toBeVisible();
 fixture.metadata.set(row.projectId,metadata('identity_mismatch'));
 await expect(page.getByText(/Repository identity changed/)).toBeVisible();await expect(page.getByRole('link',{name:'View on GitHub',exact:true})).toHaveCount(0);expect(fixture.repositoryRequests).toHaveLength(1);
});

test('a failed pending-cache read stops progress, retains facts and permits metadata retry',async({page,context})=>{
 const fixture=await setupProjects(context);fixture.rows.set(row.projectId,row);fixture.metadata.set(row.projectId,{...metadata('stale'),refreshPending:true});
 await page.clock.install();await page.goto('/p/'+row.projectId);await expect(page.getByText('Checking GitHub…',{exact:true})).toBeVisible();
 const path='**/rest/v1/rpc/get_project_repository';await page.route(path,route=>route.abort('failed'));await page.clock.runFor(2000);
 await expect(page.getByRole('button',{name:'Retry metadata',exact:true})).toBeVisible();await expect(page.getByText('Checking GitHub…',{exact:true})).toHaveCount(0);await expect(page.getByText('42',{exact:true})).toBeVisible();
 await page.unroute(path);fixture.metadata.set(row.projectId,{...metadata('stale'),refreshAllowed:true});await page.getByRole('button',{name:'Retry metadata',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh repository',exact:true})).toBeVisible();expect(fixture.repositoryRequests).toHaveLength(0);
 fixture.metadata.set(row.projectId,metadata('inaccessible'));await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByText(/Repository unavailable\. Its link/)).toBeVisible();expect(fixture.repositoryRequests).toHaveLength(0);await expect(page.getByRole('link',{name:'View on GitHub',exact:true})).toHaveCount(0);
});

test('feed stars retain zero and stale provenance while suppressed metadata has no GitHub link', async ({page,context}) => {
 const fixture=await setupProjects(context,false);fixture.rows.set(row.projectId,row);
 const value=metadata('stale');if(!value.snapshot)throw new Error('Missing fixture snapshot.');
 fixture.metadata.set(row.projectId,{...value,snapshot:{...value.snapshot,stars:0}});
 await page.goto('/');await expect(page.getByRole('link',{name:/0 GitHub stars · Star on GitHub/})).toBeVisible();await expect(page.getByText(/Stale · checked/)).toBeVisible();
 expect(fixture.repositoryReads).toBe(0);expect(fixture.repositoryRequests).toHaveLength(0);
 fixture.metadata.set(row.projectId,metadata('identity_mismatch'));await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(page.getByRole('link',{name:/Star on GitHub/})).toHaveCount(0);
 await expect(page.getByRole('link',{name:/View on GitHub/})).toHaveCount(0);
});
