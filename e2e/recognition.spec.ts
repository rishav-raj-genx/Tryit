import { mkdirSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type BrowserContext } from './fixtures';
import { makerId, origin, project, setupProjects } from './projects-fixture';
import type { MakerRecognition, RecognitionProgress, Tier } from '../src/features/recognition/contracts';
import type { MakerBoard } from '../src/features/rankings/makers';
import { record } from '../src/features/projects/queries';
interface Fixture { owner: boolean; corrected: boolean; fail: boolean; readonly recognitionAuth: boolean[]; readonly makerRequests: string[]; currentTier: Tier }
const progress: RecognitionProgress = { days: 60, green: { minimumDays: 60, requiredProjects: 3, votesEach: 15, feedbackEach: 3, requiredSupporters: 40, requiredMonths: 2, projects: 3, supporters: 40, months: 2 },
  gold: { minimumDays: 180, requiredProjects: 5, votesEach: 40, feedbackEach: 8, requiredSupporters: 150, requiredMonths: 4, projects: 0, supporters: 0, months: 0 } };
const times = { week: ['2027-01-03T18:30:00Z', '2027-01-10T18:30:00Z'], month: ['2026-12-31T18:30:00Z', '2027-01-31T18:30:00Z'], year: ['2026-12-31T18:30:00Z', '2027-12-31T18:30:00Z'] } as const;
async function setup(context: BrowserContext, owner = false): Promise<Fixture> {
  const projects = await setupProjects(context, owner);
  for (let n = 3; n <= 8; n += 1) {
    const row = project(n);
    projects.rows.set(row.projectId, { ...row, title: n === 3 ? 'Historic winner' : 'Lifetime project ' + String(n), firstPublishedAt: '2026-12-28T00:00:00Z' });
  }
  const fixture: Fixture = { owner, corrected: false, fail: false, recognitionAuth: [], makerRequests: [], currentTier: 'green' };
  await context.route(origin + '/auth/v1/logout**', async route => { await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } }); });
  await context.route(origin + '/rest/v1/rpc/revoke_own_sessions', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    expect(route.request().headers()['authorization']).toMatch(/^Bearer /);
    await route.fulfill({ json: true, headers });
  });
  await context.route(origin + '/rest/v1/rpc/get_maker_recognition', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const authenticated = Boolean(route.request().headers()['authorization']);
    fixture.recognitionAuth.push(authenticated);
    if (fixture.fail) { await route.fulfill({ status: 503, json: {}, headers }); return; }
    const ownerProgress: RecognitionProgress = fixture.corrected ? { ...progress, green: { ...progress.green, projects: 2, supporters: 30, months: 1 } }
      : fixture.currentTier === 'purple' ? { ...progress, days: 59 }
      : fixture.currentTier === 'gold' ? { days: 180, green: { ...progress.green, projects: 5, supporters: 150, months: 4 }, gold: { ...progress.gold, projects: 5, supporters: 150, months: 4 } } : progress;
    const value: MakerRecognition = { githubId: makerId, asOf: '2027-01-04T00:00:00Z', tier: fixture.corrected ? 'purple' : fixture.currentTier,
      progress: fixture.owner && authenticated ? ownerProgress : null, page: 0, nextPage: null, totalAwards: fixture.corrected ? 0 : 1,
      awards: fixture.corrected ? [] : [{ type: 'week', startsAt: '2026-12-27T18:30:00Z', endsAt: '2027-01-03T18:30:00Z', projectId: '30000000-0000-4000-8000-000000000003', title: 'Historic winner', votes: 12, scoredProjects: 5 }] };
    await route.fulfill({ json: value, headers });
  });
  await context.route(origin + '/rest/v1/rpc/get_maker_rankings', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    if (fixture.fail) { await route.fulfill({ status: 503, json: {}, headers }); return; }
    const body: unknown = route.request().postDataJSON(); if (!record(body) || !record(body['input'])) throw new Error('Missing maker request');
    const input = body['input']; const kind = input['period']; const offset = input['offset']; const page = input['page'];
    if ((kind !== 'week' && kind !== 'month' && kind !== 'year') || typeof offset !== 'number' || typeof page !== 'number') throw new Error('Invalid maker fixture');
    fixture.makerRequests.push(kind);
    const dates = times[kind];
    const value: MakerBoard = { scoringVersion: 1, timeZone: 'Asia/Kolkata', asOf: '2027-01-04T00:00:00Z', page, total: offset ? 0 : 1, nextPage: null,
      period: { kind, offset, startsAt: offset ? '2026-12-27T18:30:00Z' : dates[0], endsAt: offset ? '2027-01-03T18:30:00Z' : dates[1], closed: offset > 0, previous: offset + 1, next: offset ? offset - 1 : null },
      makers: offset ? [] : [{ rank: 1, supporters: 15, fiveSupportProjects: 2, firstPublishedAt: '2027-01-04T00:00:00Z', makerGithubId: makerId, makerGithubUsername: 'fixture-maker', makerDisplayName: 'Fixture maker', tier: fixture.currentTier,
        projects: [{ projectId: '30000000-0000-4000-8000-000000000001', title: 'First selected', votes: 12 }, { projectId: '30000000-0000-4000-8000-000000000002', title: 'Second selected', votes: 8 }] }] };
    await route.fulfill({ json: value, headers });
  });
  return fixture;
}
test('Makers use the supporter union, show selection and tier, preserve period controls', async ({ page, context }) => {
  const fixture = await setup(context);
  await page.goto('/leaderboard?board=makers');
  await expect(page.getByRole('heading', { name: 'Maker rankings', exact: true })).toBeVisible();
  await expect(page.locator('.ranking-row')).toContainText('15 distinct supporters across 2 selected projects');
  await expect(page.locator('.ranking-row')).toContainText('Shared supporters count once');
  await expect(page.getByRole('link', { name: 'First selected', exact: true })).toBeVisible();
  await expect(page.getByText('Green · Established', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Month', exact: true }).click();
  await expect(page.locator('.ranking-row')).toContainText('15 distinct supporters');
  await page.getByRole('link', { name: 'Year', exact: true }).click();
  await expect(page.locator('.ranking-row')).toContainText('15 distinct supporters');
  await page.getByRole('link', { name: 'Previous year', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No scored makers in this period' })).toBeVisible();
  expect(fixture.makerRequests).toEqual(['week', 'month', 'year', 'year']);
});
test('public profile shows badge provenance and tier without owner progress', async ({ page, context }) => {
  const fixture = await setup(context);
  await page.goto('/u/' + makerId);
  await expect(page.getByRole('heading', { name: 'Week Winner', exact: true })).toBeVisible();
  await expect(page.locator('.award-card').getByRole('link', { name: 'Historic winner', exact: true })).toHaveAttribute('href', '/p/30000000-0000-4000-8000-000000000003');
  await expect(page.locator('.award-card')).toContainText('28 Dec 2026, 00:00');
  await expect(page.locator('.award-card')).toContainText('4 Jan 2027, 00:00');
  await expect(page.getByRole('region', { name: 'Your tier progress' })).toHaveCount(0);
  expect(fixture.recognitionAuth.every(value => !value)).toBe(true);
});
test('owner progress includes every requirement; correction clears awards and downgrades', async ({ page, context }) => {
  const fixture = await setup(context, true);
  await page.goto('/u/' + makerId);
  const progressRegion = page.getByRole('region', { name: 'Your tier progress' });
  await expect(progressRegion).toContainText('40 / 40'); await expect(progressRegion).toContainText('60 / 60');
  await expect(progressRegion).toContainText('15 distinct eligible upvoters and 3 distinct eligible non-owner feedback authors');
  await expect(progressRegion).toContainText('40 distinct eligible upvoters and 8 distinct eligible non-owner feedback authors');
  expect(fixture.recognitionAuth.every(Boolean)).toBe(true);
  fixture.corrected = true;
  await page.getByRole('button', { name: 'Refresh recognition', exact: true }).click();
  await expect(page.getByText('Purple · Maker', { exact: true })).toBeVisible();
  await expect(page.locator('.recognition .award-card').getByRole('link', { name: 'Historic winner', exact: true })).toHaveCount(0);
  await expect(page.getByText('No period Winner badges.', { exact: false })).toBeVisible();
});
test('failed profile recognition clears tier/provenance/progress and retries honestly', async ({ page, context }) => {
  const fixture = await setup(context, true);
  await page.goto('/u/' + makerId);
  await expect(page.getByRole('heading', { name: 'Week Winner', exact: true })).toBeVisible();
  fixture.fail = true; await page.getByRole('button', { name: 'Refresh recognition', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Recognition could not be loaded');
  await expect(page.locator('.tier-label')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Your tier progress' })).toHaveCount(0);
  fixture.fail = false; await page.getByRole('button', { name: 'Retry recognition', exact: true }).click();
  await expect(page.locator('.recognition .tier-label')).toHaveText('Green · Established');
});
for (const width of [320, 1440]) for (const currentTier of ['purple', 'green', 'gold'] as const) test(`readable ${currentTier} tier, owner progress and badge keyboard layout at ${String(width)}`, async ({ page, context }) => {
  const fixture = await setup(context, true); fixture.currentTier = currentTier;
  await page.setViewportSize({ width, height: 1000 }); await page.goto('/u/' + makerId);
  await expect(page.getByRole('heading', { name: 'Week Winner', exact: true })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const refresh = page.getByRole('button', { name: 'Refresh recognition', exact: true }); await refresh.focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Week Winner', exact: true })).toBeVisible();
  mkdirSync('/tmp/tryit-7c-evidence', { recursive: true });
  await page.screenshot({ path: `/tmp/tryit-7c-evidence/profile-${currentTier}-${String(width)}-${test.info().project.name}.png`, fullPage: true });
});
test('sign-out clears owner progress and rereads public recognition without a bearer', async ({ page, context }) => {
  const fixture = await setup(context, true);
  await page.goto('/u/' + makerId);
  await expect(page.getByRole('region', { name: 'Your tier progress' })).toBeVisible();
  const accountPage = await context.newPage();
  await accountPage.goto('/profile');
  await accountPage.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Your tier progress' })).toHaveCount(0);
  await expect(page.locator('.recognition .tier-label')).toHaveText('Green · Established');
  expect(fixture.recognitionAuth.at(-1)).toBe(false);
});
