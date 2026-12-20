import { randomUUID } from 'node:crypto';
import { expect, type BrowserContext } from '@playwright/test';
import { communityRpc } from './community-evidence.ts';
interface OperatingBrowserOptions {
  readonly owner: BrowserContext;
  readonly ownerToken: string;
  readonly sql: (query: string) => string;
}
export async function runOperatingBrowserChecks(options: OperatingBrowserOptions): Promise<void> {
  const page=await options.owner.newPage();
  const projectId=randomUUID(); const reason='Synthetic native pause '+randomUUID();
  const original=options.sql('select changed_at::text from private.operating_controls where singleton and revision=0 and not participation_paused;').trim();
  if (!original || options.sql('select count(*) from private.operating_events;').trim()!=='0') throw new Error('Native pause requires the fresh synthetic operating fixture.');
  try {
    await page.goto('http://127.0.0.1:4173/');
    await expect(page.getByText('Accepting new activity.',{exact:true})).toBeVisible();
    const input={action:'create',projectId,requestId:randomUUID(),expectedRevision:0,fields:{title:'Synthetic pause draft'}};
    const created=await communityRpc(page,options.ownerToken,'mutate_project',{input}); expect(created.status).toBe(200);
    options.sql(`select private.operator_set_operating_mode(true,'Synthetic native maintenance','${reason}',0);`);
    await page.goto('http://127.0.0.1:4173/p/'+projectId+'/edit');
    await expect(page.getByText('New activity is paused.',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Save draft',exact:true})).toBeDisabled();
    await expect(page.getByRole('button',{name:'Delete project',exact:true})).toBeEnabled();
    const blocked=await communityRpc(page,options.ownerToken,'mutate_project',{input:{...input,projectId:randomUUID(),requestId:randomUUID()}});
    expect(blocked.status).toBe(503);expect(blocked.value).toMatchObject({code:'PT503'});
    expect((await communityRpc(page,options.ownerToken,'mutate_project',{input})).status).toBe(200);
    expect((await communityRpc(page,options.ownerToken,'mutate_project',{input:{action:'delete',projectId,requestId:randomUUID(),expectedRevision:0,confirmation:'DELETE'}})).status).toBe(200);
    options.sql(`select private.operator_set_operating_mode(false,'','${reason}',1);`);
    await page.goto('http://127.0.0.1:4173/');await expect(page.getByText('Accepting new activity.',{exact:true})).toBeVisible();
    process.stdout.write('Native participation pause: actual REST PT503/HTTP503, paused UI, accepted receipt reconciliation, owner deletion and resume status passed.\n');
  } finally {
    await page.close();
    options.sql(`do $$begin if exists(select 1 from private.operating_events where reason<>'${reason}') then raise exception 'Unowned operating event prevents fixture cleanup';end if;end;$$;
      begin;delete from private.operating_events where reason='${reason}';update private.operating_controls set participation_paused=false,public_message='',revision=0,changed_at='${original}'::timestamptz where singleton;commit;`);
  }
}
