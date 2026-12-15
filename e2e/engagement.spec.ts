import { test, expect } from './fixtures';
import AxeBuilder from '@axe-core/playwright';
import { project, setupProjects } from './projects-fixture';
const row = project(1);
test('rapid taps serialize desired states without duplicate support', async ({ page, context }) => {
  const fixture = await setupProjects(context, true, true); fixture.rows.set(row.projectId, row);
  let release: (() => void) | undefined; fixture.voteWait = new Promise<void>(resolve => { release = resolve; });
  await page.goto(`/p/${row.projectId}`); const vote = page.getByRole('button', { name: 'Upvote', exact: true }); await expect(vote).toBeEnabled();
  await vote.click(); await expect(page.getByRole('button', { name: 'Undo upvote' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Undo upvote' }).click(); await expect(vote).toHaveAttribute('aria-pressed', 'false');
  expect(fixture.voteInputs).toHaveLength(1); release?.();
  await expect(page.getByRole('status').filter({ hasText: '0 upvotes. Your vote is off.' })).toBeVisible();
  expect(fixture.voteInputs.map(input => [input.on, input.expectedRevision])).toEqual([[true, 0], [false, 1]]);
  await expect(page.getByText('0 upvotes', { exact: true })).toBeVisible();
});
test('lost vote response reconciles and retry preserves the exact mutation', async ({ page, context }) => {
  const fixture = await setupProjects(context, true, true); fixture.rows.set(row.projectId, row); fixture.loseVoteReply = true;
  await page.goto(`/p/${row.projectId}`); await page.getByRole('button', { name: 'Upvote', exact: true }).click();
  await expect(page.getByText('1 upvote', { exact: true })).toBeVisible(); await expect(page.getByRole('button', { name: 'Undo upvote' })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry same vote' }).click();
  await expect(page.getByRole('button', { name: 'Undo upvote' })).toBeEnabled();
  expect(fixture.voteInputs).toHaveLength(2); expect(fixture.voteInputs[1]).toEqual(fixture.voteInputs[0]);
  expect(fixture.votes.get(row.projectId)).toEqual({ on: true, revision: 1 });
});
test('another client revision conflict shows current state before deliberate undo', async ({ page, context }) => {
  const fixture = await setupProjects(context, true, true); fixture.rows.set(row.projectId, row);
  await page.goto(`/p/${row.projectId}`); await expect(page.getByRole('button', { name: 'Upvote', exact: true })).toBeEnabled();
  fixture.votes.set(row.projectId, { on: true, revision: 2 });
  await page.getByRole('button', { name: 'Upvote', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('changed in another tab');
  await expect(page.getByRole('button', { name: 'Undo upvote' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Undo upvote' }).click(); await expect(page.getByText('0 upvotes', { exact: true })).toBeVisible();
  expect(fixture.voteInputs[1]?.expectedRevision).toBe(2);
});
test('Try live opens directly through logging failure, three clicks and scripted events', async ({ page, context }) => {
  const fixture = await setupProjects(context, true, true); fixture.rows.set(row.projectId, row); fixture.failClick = true;
  await context.route('https://demo.example.com/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>External demo fixture</h1>' }));
  await page.goto(`/p/${row.projectId}`); const link = page.getByRole('link', { name: /Try live/ }); await expect(link).toHaveAttribute('href', row.liveUrl);
  await link.dispatchEvent('auxclick', { button: 1 }); expect(fixture.clickInputs).toHaveLength(0);
  for (let n = 0; n < 3; n += 1) { const opening = page.waitForEvent('popup'); await link.click(); const demo = await opening; await expect(demo.getByRole('heading', { name: 'External demo fixture' })).toBeVisible(); await demo.close(); await page.bringToFront(); }
  await expect.poll(() => fixture.clickInputs.length).toBe(3);
  await expect(page.getByRole('status').filter({ hasText: 'Click count could not be confirmed' })).toBeVisible();
  expect(new Set(fixture.clickInputs).size).toBe(1);
});
test('guest and maker can navigate but do not log clicks or cast self votes', async ({ page, context }) => {
  const fixture = await setupProjects(context, false); fixture.rows.set(row.projectId, row);
  await context.route('https://demo.example.com/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>External demo fixture</h1>' }));
  await page.goto(`/p/${row.projectId}`); await expect(page.getByRole('button', { name: 'Upvote', exact: true })).toBeDisabled();
  const popup = page.waitForEvent('popup'); await page.getByRole('link', { name: /Try live/ }).click(); await (await popup).close();
  expect(fixture.clickInputs).toHaveLength(0); expect(fixture.voteInputs).toHaveLength(0); await expect(page.getByRole('heading', { name: 'Maker-only Try live evidence' })).toHaveCount(0);
});
test('failed read has an unavailable count and a working recovery', async ({ page, context }) => {
  const fixture = await setupProjects(context, true, true); fixture.rows.set(row.projectId, row); fixture.failEngagement = true;
  await page.goto(`/p/${row.projectId}`); await expect(page.getByText('Count unavailable.', { exact: true })).toBeVisible(); await expect(page.getByText('0 upvotes', { exact: true })).toHaveCount(0);
  fixture.failEngagement = false; await page.getByRole('button', { name: 'Retry engagement' }).click(); await expect(page.getByText('0 upvotes', { exact: true })).toBeVisible();
  fixture.rows.set(row.projectId, { ...row, visibility: 'hidden' }); await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'Project unavailable' })).toBeVisible(); await expect(page.getByRole('region', { name: 'Project engagement' })).toHaveCount(0);
});
for (const width of [320, 1440]) test(`maker definitions, dates, keyboard and layout at ${String(width)}px`, async ({ page, context }) => {
  const fixture = await setupProjects(context); fixture.rows.set(row.projectId, row); fixture.clickInputs.push(row.projectId);
  await page.setViewportSize({ width, height: 900 }); await page.goto(`/p/${row.projectId}`);
  await expect(page.getByRole('button', { name: 'Upvote', exact: true })).toBeDisabled(); await expect(page.getByText('You cannot upvote your own project.')).toBeVisible();
  await expect(page.getByText('1 account that clicked Try live', { exact: true })).toBeVisible();
  await expect(page.getByText(/A click proves neither an external visit nor a signup/)).toBeVisible(); await expect(page.getByText(/Dates use Asia\/Kolkata/)).toBeVisible();
  await page.getByText('First-click dates · latest 31 dates', { exact: true }).focus(); await page.keyboard.press('Enter'); await expect(page.getByText('2026-12-15', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({ path: `/tmp/tryit-5b-evidence/metrics-${String(width)}-${test.info().project.name}.png`, fullPage: true });
});

test('keyboard voting announces the confirmed count and own state',async({page,context})=>{
 const fixture=await setupProjects(context,true,true);fixture.rows.set(row.projectId,row);await page.goto(`/p/${row.projectId}`);const engagement=page.getByRole('region',{name:'Project engagement',exact:true});const vote=engagement.getByRole('button',{name:'Upvote',exact:true});await expect(vote).toBeEnabled();await vote.focus();await page.keyboard.press('Enter');await expect(engagement.getByRole('status')).toContainText('1 upvote. Your vote is on.');await engagement.getByRole('button',{name:'Undo upvote',exact:true}).focus();await page.keyboard.press('Enter');await expect(engagement.getByRole('status')).toContainText('0 upvotes. Your vote is off.');
});
