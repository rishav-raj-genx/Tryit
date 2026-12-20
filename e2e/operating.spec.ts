import { mkdirSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext } from './fixtures';
import { origin, project, setupProjects } from './projects-fixture';

interface Mode { paused: boolean; failed: boolean }
async function status(context: BrowserContext, mode: Mode): Promise<void> {
  await context.route(origin + '/rest/v1/rpc/get_operating_status', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    await route.fulfill({ status: mode.failed ? 503 : 200, json: mode.failed ? {} : { participationPaused: mode.paused, message: mode.paused ? 'Synthetic maintenance <script>unsafe()</script>' : '', revision: mode.paused ? 1 : 2, changedAt: '2026-12-16T00:00:00Z' }, headers });
  });
}
for (const width of [320, 390, 768, 1440]) test(`participation status, retry and accessible reflow at ${String(width)}`, async ({ page, context }) => {
  await setupProjects(context, false);
  const mode: Mode = { paused: true, failed: false }; await status(context, mode);
  await page.setViewportSize({ width, height: 900 }); await page.goto('/');
  const region = page.getByRole('region', { name: 'Participation status' });
  await expect(region.getByText('New activity is paused.')).toBeVisible();
  await region.locator('summary').focus(); await page.keyboard.press('Enter');
  await expect(region.getByText('Synthetic maintenance <script>unsafe()</script>', { exact: true })).toBeVisible();
  await expect(region.locator('script')).toHaveCount(0);
  await expect(region).toContainText('remove your data, report safety concerns and use moderation');
  expect((await new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze()).violations).toEqual([]);
  await page.evaluate(() => { document.documentElement.style.fontSize='200%'; });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  mkdirSync('/tmp/tryit-8e-repair-evidence/ui',{recursive:true,mode:0o700});
  await page.screenshot({path:'/tmp/tryit-8e-repair-evidence/ui/paused-'+test.info().project.name+'-'+String(width)+'.png',fullPage:true});
  mode.failed=true; await page.evaluate(() => window.dispatchEvent(new Event('tryit:operating-status-changed')));
  await expect(region.getByRole('alert')).toHaveText('Status unavailable.');
  mode.failed=false; mode.paused=false; await region.getByRole('button', { name: 'Retry status' }).click();
  await expect(region).toContainText('Accepting new activity.');
});
test('paused peer cannot add upvote but can undo an accepted vote and browse', async ({ page, context }) => {
  const fixture=await setupProjects(context,true,true); const row=project(1); fixture.rows.set(row.projectId,row);
  const mode: Mode={paused:false,failed:false}; await status(context,mode);
  await page.goto('/p/'+row.projectId); await page.getByRole('button',{name:'Upvote',exact:true}).click();
  await expect(page.getByRole('button',{name:'Undo upvote',exact:true})).toBeEnabled();
  mode.paused=true; await page.evaluate(() => window.dispatchEvent(new Event('tryit:operating-status-changed')));
  await expect(page.getByText('New activity is paused.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Undo upvote',exact:true}).click();
  await expect(page.getByRole('button',{name:'Upvote',exact:true})).toBeDisabled();
  await expect(page.getByText('0 upvotes',{exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:/Try live/})).toHaveAttribute('href',row.liveUrl);
  expect(fixture.voteInputs.map(input=>input.on)).toEqual([true,false]);
});
test('paused owner keeps local edits and deletion controls while new saves stay disabled', async ({ page, context }) => {
  const fixture=await setupProjects(context); const row={...project(1),state:'draft' as const,firstPublishedAt:null}; fixture.rows.set(row.projectId,row);
  const mode: Mode={paused:true,failed:false}; await status(context,mode);
  await page.goto('/p/'+row.projectId+'/edit');
  await expect(page.getByRole('button',{name:'Save draft',exact:true})).toBeDisabled();
  await page.getByLabel('Title',{exact:true}).fill('Kept synthetic local edit');
  await expect(page.getByRole('button',{name:'Delete project',exact:true})).toBeEnabled();
  mode.failed=true; await page.evaluate(() => window.dispatchEvent(new Event('tryit:operating-status-changed')));
  await expect(page.getByText('Status unavailable.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Save draft',exact:true})).toBeDisabled();
  await expect(page.getByRole('button',{name:'Delete project',exact:true})).toBeEnabled();
  mode.failed=false;mode.paused=false;await page.getByRole('button',{name:'Retry status'}).click();
  await expect(page.getByRole('button',{name:'Save draft',exact:true})).toBeEnabled();
  await expect(page.getByLabel('Title',{exact:true})).toHaveValue('Kept synthetic local edit');
});
