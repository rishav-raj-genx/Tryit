import {expect,test,type BrowserContext} from './fixtures';
import AxeBuilder from '@axe-core/playwright';
const origin='https://abcdefghijklmnopqrst.supabase.co';
const githubId='900000000000001';
interface RequestRow { readonly id:string;readonly category:string;readonly note:string;state:'open'|'reviewed' }
interface Fixture {status:'active'|'suspended'|'pending';closed:boolean;revoked:boolean;loseReply:boolean;readonly requests:RequestRow[];revocations:number;closures:number;revocationUnavailable:boolean}
async function setup(context:BrowserContext,status:Fixture['status']):Promise<Fixture>{
  const fixture:Fixture={status,closed:false,revoked:false,loseReply:false,requests:[],revocations:0,closures:0,revocationUnavailable:false};
  const expires=Math.floor(Date.now()/1000)+3600;
  const user={id:'00000000-0000-4000-8000-000000000001',aud:'authenticated',created_at:'2026-12-15T00:00:00Z',app_metadata:{provider:'github',providers:['github']},user_metadata:{}};
  const token=[Buffer.from('{"alg":"HS256"}').toString('base64url'),Buffer.from(JSON.stringify({sub:user.id,exp:expires})).toString('base64url'),Buffer.from('synthetic-signature').toString('base64url')].join('.');
  await context.addInitScript((session)=>{if(!localStorage.getItem('lifecycle.seeded')){localStorage.setItem('tryit.auth',JSON.stringify(session));localStorage.setItem('lifecycle.seeded','yes');}},{access_token:token,refresh_token:'synthetic-refresh',expires_at:expires,expires_in:3600,token_type:'bearer',user});
  await context.route(`${origin}/**`,async(route)=>{
    const path=new URL(route.request().url()).pathname;const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'};
    if(route.request().method()==='OPTIONS'){await route.fulfill({status:204,headers});return;}
    if(path==='/auth/v1/logout'){await route.fulfill({status:204,headers});return;}
    if(fixture.closed||fixture.revoked){await route.fulfill({status:403,json:{code:'42501'},headers});return;}
    const profile={displayName:'Shared fixture name',githubId,githubUsername:'fixture-maker-a'};
    if(path.endsWith('/activate_github_account')){await route.fulfill({json:fixture.status==='active'?{status:'active',profile}:{status:fixture.status,githubId},headers});return;}
    if(path.endsWith('/get_own_profile')){await route.fulfill({json:{profile,revision:0},headers});return;}
    if(path.endsWith('/get_account_privacy')){await route.fulfill({json:{status:fixture.status,role:'member',githubId,githubUsername:profile.githubUsername,displayName:profile.displayName,activatedAt:'2026-12-15T00:00:00Z',email:'synthetic-private'},headers});return;}
    if(path.endsWith('/get_account_requests')){await route.fulfill({json:fixture.requests,headers});return;}
    if(path.endsWith('/submit_account_request')){
      const body:unknown=route.request().postDataJSON();if(typeof body!=='object'||body===null||!('input'in body)||typeof body.input!=='object'||body.input===null)throw new Error('Invalid request fixture.');
      const input=body.input;if(!('requestId'in input)||typeof input.requestId!=='string'||!('category'in input)||typeof input.category!=='string'||!('note'in input)||typeof input.note!=='string')throw new Error('Invalid request shape.');
      if(!fixture.requests.some(row=>row.id===input.requestId))fixture.requests.push({id:input.requestId,category:input.category,note:input.note,state:'open'});
      await route.fulfill({json:{id:input.requestId,state:'open'},headers});return;
    }
    if(path.endsWith('/revoke_own_sessions')){fixture.revocations++;if(fixture.revocationUnavailable){await route.fulfill({status:503,json:{},headers});return;}fixture.revoked=true;await route.fulfill({json:true,headers});return;}
    if(path.endsWith('/close_own_account')){
      expect(route.request().postDataJSON()).toEqual({confirmation:'CLOSE'});fixture.closed=true;fixture.closures++;
      if(fixture.loseReply){await route.abort('failed');return;}await route.fulfill({json:{closed:true},headers});return;
    }
    await route.fallback();
  });return fixture;
}
test('suspended account keeps privacy and private safety/review access without participation',async({page,context})=>{
  const fixture=await setup(context,'suspended');await page.goto('/settings');const main=page.getByRole('main');
  await expect(page.getByRole('region',{name:'Your account',exact:true})).toContainText('suspended');await expect(main.getByRole('textbox',{name:'Display name',exact:true})).toHaveCount(0);
  await main.getByRole('button',{name:'Show my account data'}).click();await expect(main.getByText(githubId,{exact:true})).toBeVisible();expect(await main.innerText()).not.toContain('synthetic-private');
  await page.getByRole('navigation',{name:'More navigation'}).getByRole('link',{name:'Help',exact:true}).click();
  await expect(main.getByRole('link',{name:'GitHub account recovery guide'})).toHaveAttribute('href',/docs.github.com/);
  await main.getByLabel('Request category').selectOption('urgent_safety');await main.getByLabel('Account request note').fill('Synthetic restricted safety review');
  await main.getByRole('button',{name:'Record account request'}).click();await expect(main.getByRole('status')).toContainText('recorded');
  await expect(main.getByRole('listitem').getByText('Synthetic restricted safety review',{exact:true})).toBeVisible();expect(fixture.requests).toHaveLength(1);
  const retry = page.waitForResponse((response)=>response.url().endsWith('/submit_account_request'));
  await main.getByRole('button',{name:'Record account request'}).click();await retry;expect(fixture.requests).toHaveLength(1);
  const request=fixture.requests[0];if(!request)throw new Error('Missing request fixture.');request.state='reviewed';
  await main.getByRole('button',{name:'Check existing requests'}).click();await expect(main.locator('.account-requests')).toContainText('reviewed');
  expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze()).violations).toEqual([]);
});
test('confirmed closure clears private UI/storage and signs out another open tab',async({page,context})=>{
  const fixture=await setup(context,'active');await page.goto('/settings');await expect(page.getByRole('textbox',{name:'Display name',exact:true})).toBeVisible();
  const second=await context.newPage();await second.goto('/profile');await expect(second.getByText(`GitHub ID ${githubId}`,{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Close account',exact:true}).click();const confirm=page.getByRole('button',{name:'Permanently close account'});await expect(confirm).toBeDisabled();
  await page.getByRole('textbox',{name:'Type CLOSE to confirm'}).fill('wrong');await expect(confirm).toBeDisabled();expect(fixture.closures).toBe(0);
  await page.getByRole('textbox',{name:'Type CLOSE to confirm'}).fill('CLOSE');await confirm.click();
  await expect(page.getByRole('region',{name:'Your account',exact:true})).toContainText('account is closed');
  await expect(page.getByRole('textbox',{name:'Display name',exact:true})).toHaveCount(0);
  await expect(second.getByText(`GitHub ID ${githubId}`,{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>localStorage.getItem('tryit.auth'))).toBeNull();expect(fixture.closures).toBe(1);
  await page.reload();await expect(page.getByRole('button',{name:'Close account',exact:true})).toHaveCount(0);
});
test('unconfirmed closure reports uncertainty and clears projected account data',async({page,context})=>{
  const fixture=await setup(context,'pending');fixture.loseReply=true;await page.goto('/settings');
  await page.getByRole('button',{name:'Close account',exact:true}).click();await page.getByRole('textbox',{name:'Type CLOSE to confirm'}).fill('CLOSE');
  await page.getByRole('button',{name:'Permanently close account'}).click();await expect(page.getByRole('region',{name:'Your account',exact:true})).toContainText('could not be confirmed');
  expect(fixture.closed).toBe(true);expect(await page.evaluate(()=>localStorage.getItem('tryit.auth'))).toBeNull();
  await expect(page.getByRole('textbox',{name:'Type CLOSE to confirm'})).toHaveCount(0);
});
test('all-device sign-out calls the server revocation path and clears current state',async({page,context})=>{
  const fixture=await setup(context,'active');await page.goto('/settings');await page.getByRole('button',{name:'Sign out all devices'}).click();
  await expect(page.getByRole('region',{name:'Your account',exact:true})).toContainText('Signed out.');expect(fixture.revocations).toBe(1);
  await page.goto('/help');await expect(page.getByRole('button',{name:'Record account request'})).toHaveCount(0);
  await expect(page.getByRole('link',{name:'GitHub account recovery guide'})).toBeVisible();
});

test('SDK logout alone does not claim confirmed global revocation when the ledger endpoint fails',async({page,context})=>{
  const fixture=await setup(context,'active');fixture.revocationUnavailable=true;await page.goto('/settings');
  await page.getByRole('button',{name:'Sign out all devices'}).click();
  await expect(page.getByRole('region',{name:'Your account',exact:true})).toContainText('Server sign-out could not be confirmed');
  expect(await page.evaluate(()=>localStorage.getItem('tryit.auth'))).toBeNull();expect(fixture.revoked).toBe(false);
});
