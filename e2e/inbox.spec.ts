import AxeBuilder from '@axe-core/playwright';
import {expect,test,type BrowserContext} from './fixtures';
import {setupComments} from './comments-fixture';
import {origin,project} from './projects-fixture';
import type {InboxNotice} from '../src/features/inbox/contracts';
const row=project(1);
async function setupInbox(context:BrowserContext) {
 const comments=await setupComments(context,true,false);
 const root=comments.seed('Original root resolved through a pointer');
 const child=comments.seed('Current reply resolved through a pointer',false,root);
 const notice:InboxNotice={noticeId:'80000000-0000-4000-8000-000000000001',createdAt:'2026-12-15T10:00:00Z',readAt:null,reasons:['feedback','mention'],projectId:row.projectId,projectTitle:'Project 01',commentId:child,rootId:root,actor:{githubId:'900000000000002',githubUsername:'fixture-peer',displayName:'Shared name'}};
 const model={items:[notice] as InboxNotice[],fail:false,loseMark:false,markInputs:[] as string[],reads:0,unreadReads:0};
 await context.route(`${origin}/rest/v1/rpc/**`,async route=>{
  const path=new URL(route.request().url()).pathname;
  if(!['/get_inbox_unread','/list_inbox','/mark_notice_read'].some(suffix=>path.endsWith(suffix))){await route.fallback();return;}
  const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'};
  if(route.request().method()==='OPTIONS'){await route.fulfill({status:204,headers});return;}
  expect(route.request().headers()['authorization']).toMatch(/^Bearer /);
  if(model.fail){await route.abort('failed');return;}
  const summary={unread:model.items.filter(item=>item.readAt===null).length,asOf:'2026-12-15T10:00:00Z'};
  if(path.endsWith('/get_inbox_unread')){model.unreadReads+=1;await route.fulfill({headers,json:summary});return;}
  if(path.endsWith('/list_inbox')){model.reads+=1;await route.fulfill({headers,json:{...summary,items:model.items,nextCursor:null}});return;}
  model.markInputs.push(route.request().postData()??'');model.items=model.items.map(item=>({...item,readAt:item.readAt??'2026-12-15T10:01:00Z'}));
  if(model.loseMark){model.loseMark=false;await route.abort('failed');return;}await route.fulfill({headers,json:true});
 });
 return {comments,model,root,child};
}
test('pointer inbox opens an older reply thread and focuses it for keyboard users',async({page,context})=>{
 const fixture=await setupInbox(context);for(let n=0;n<6;n+=1)fixture.comments.seed('Newer feedback '+String(n));await page.goto('/inbox');await expect(page.getByRole('link',{name:'Inbox (1 unread)',exact:true})).toBeVisible();await expect(page.getByText('Current reply resolved through a pointer',{exact:true})).toHaveCount(0);
 await page.getByRole('link',{name:'Open thread in Project 01'}).focus();await page.keyboard.press('Enter');await expect(page).toHaveURL(new RegExp('thread='+fixture.child));await expect(page.getByText('Original root resolved through a pointer',{exact:true})).toBeVisible();await expect(page.locator('#comment-'+fixture.child)).toBeFocused();await page.getByRole('link',{name:'All feedback',exact:true}).click();await expect(page).toHaveURL('/p/'+row.projectId);
});
test('mark read lost response reconciles server state without an invented decrement',async({page,context})=>{
 const {model}=await setupInbox(context);await page.goto('/inbox');await page.getByRole('button',{name:'Mark read',exact:true}).waitFor();model.loseMark=true;await page.getByRole('button',{name:'Mark read',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Read status could not be confirmed');await expect(page.getByRole('status')).toContainText('0 unread notices');await expect(page.getByRole('button',{name:'Mark read',exact:true})).toHaveCount(0);expect(model.markInputs).toHaveLength(1);
});
test('navigation and focus remove unavailable notices and recover failed reads',async({page,context})=>{
 const {model}=await setupInbox(context);await page.goto('/inbox');await expect(page.getByRole('link',{name:'Open thread in Project 01'})).toBeVisible();model.fail=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByRole('alert')).toContainText('could not be loaded');await expect(page.getByRole('link',{name:'Open thread in Project 01'})).toHaveCount(0);model.fail=false;model.items=[];await page.getByRole('button',{name:'Refresh inbox'}).click();await expect(page.getByText('No visible notices on this page.')).toBeVisible();const before=model.reads;await page.getByRole('navigation',{name:'More navigation'}).getByRole('link',{name:'Help',exact:true}).click();await expect.poll(()=>model.unreadReads).toBeGreaterThan(0);await page.getByRole('link',{name:'Inbox (0 unread)',exact:true}).click();await expect.poll(()=>model.reads).toBeGreaterThan(before);
});
test('guest direct inbox has no private read',async({page,context})=>{
 await setupComments(context,false);let reads=0;page.on('request',request=>{if(/\/(list_inbox|get_inbox_unread|mark_notice_read)$/.test(new URL(request.url()).pathname)&&request.method()!=='OPTIONS')reads+=1;});await page.goto('/inbox');await expect(page.getByText('Continue with an active GitHub account to read your inbox.')).toBeVisible();expect(reads).toBe(0);
});
for(const width of [320,1440])test(`inbox touch, keyboard and accessible recovery at ${String(width)}px`,async({page,context})=>{
 await setupInbox(context);await page.setViewportSize({width,height:900});await page.goto('/inbox');const mark=page.getByRole('button',{name:'Mark read',exact:true});await expect(mark).toBeVisible();expect((await mark.boundingBox())?.height).toBeGreaterThanOrEqual(44);await mark.focus();await page.keyboard.press('Enter');await expect(page.getByRole('status')).toContainText('0 unread notices');expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`/tmp/tryit-5d-evidence/inbox-${String(width)}-${test.info().project.name}.png`,fullPage:true});
});

test('filtered feed return survives inbox and thread navigation',async({page,context})=>{
 const {root}=await setupInbox(context);await page.goto('/?q=Project&tag=ts');await page.getByRole('link',{name:'Project 01',exact:true}).click();await page.getByRole('link',{name:/^Inbox/}).click();await page.getByRole('link',{name:'Open thread in Project 01'}).click();await expect(page.locator('#comment-'+root)).toBeVisible();await page.getByRole('link',{name:'All feedback',exact:true}).click();await page.getByRole('link',{name:'← Back to projects',exact:true}).click();await expect(page).toHaveURL('/?q=Project&tag=ts');
});
