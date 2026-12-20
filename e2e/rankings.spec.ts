import AxeBuilder from '@axe-core/playwright';
import { mkdirSync } from 'node:fs';
import { test, expect, type BrowserContext } from './fixtures';
import { setupProjects, origin } from './projects-fixture';
import { rankingPeriod, type ProjectBoard, type RankedProject, type RankingInput, type RankingPeriod } from '../src/features/rankings/contracts';
import { record } from '../src/features/projects/queries';
interface Fixture { fail: boolean; hidden: boolean; readonly requests: RankingInput[]; delay: Promise<void> | null }
const windows: Readonly<Record<RankingPeriod, readonly [string, string, string]>> = {
  week: ['2026-12-27T18:30:00Z', '2027-01-03T18:30:00Z', '2026-12-20T18:30:00Z'],
  month: ['2026-11-30T18:30:00Z', '2026-12-31T18:30:00Z', '2026-10-31T18:30:00Z'],
  year: ['2025-12-31T18:30:00Z', '2026-12-31T18:30:00Z', '2024-12-31T18:30:00Z'],
};
async function setup(context: BrowserContext): Promise<Fixture> {
  const fixture: Fixture = { fail: false, hidden: false, requests: [], delay: null };
  await context.route(origin + '/rest/v1/rpc/get_project_rankings', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const body: unknown = route.request().postDataJSON();
    if (!record(body) || !record(body['input'])) throw new Error('Missing ranking input');
    const raw = body['input'];
    if (!rankingPeriod(raw['period']) || typeof raw['offset'] !== 'number' || typeof raw['page'] !== 'number') throw new Error('Invalid ranking input');
    const input: RankingInput = { period: raw['period'], offset: raw['offset'], page: raw['page'] };
    fixture.requests.push(input);
    const delay = fixture.delay;
    if (delay) await delay;
    if (fixture.fail) { await route.fulfill({ status: 503, json: { code: 'unavailable' }, headers }); return; }
    const times = windows[input.period];
    const rows: readonly RankedProject[] = input.offset > 1 ? [] : Array.from({ length: fixture.hidden ? 24 : 25 }, (_, n) => ({
      rank: n + 1, votes: 50 - n, projectId: `30000000-0000-4000-8000-${String(n + (fixture.hidden ? 2 : 1)).padStart(12, '0')}`,
      title: `Ranked ${String(n + (fixture.hidden ? 2 : 1))}`, tagline: 'A synthetic project <script>never executed</script>',
      firstPublishedAt: input.offset ? times[2] : times[0], makerGithubId: '900000000000001', makerGithubUsername: 'fixture-maker', makerDisplayName: 'Fixture maker',
    }));
    const result: ProjectBoard = { scoringVersion: 1, timeZone: 'Asia/Kolkata', asOf: '2026-12-30T00:00:00Z',
      period: { kind: input.period, offset: input.offset, startsAt: input.offset === 1 ? times[2] : input.offset > 1 ? '2024-01-01T00:00:00Z' : times[0],
        endsAt: input.offset === 1 ? times[0] : input.offset > 1 ? '2024-01-02T00:00:00Z' : times[1], closed: input.offset > 0,
        previous: input.offset + 1, next: input.offset ? input.offset - 1 : null },
      page: input.page, nextPage: rows.length > (input.page + 1) * 20 ? input.page + 1 : null, total: rows.length,
      winner: rows[0] ?? null, award: null, projects: rows.slice(input.page * 20, (input.page + 1) * 20) };
    await route.fulfill({ json: result, headers });
  });
  return fixture;
}
test('week/month/year, server dates, previous period and yearly winner without a badge claim', async ({ page, context }) => {
  const fixture = await setup(context);
  await page.goto('/leaderboard');
  await expect(page).toHaveTitle('Project rankings · Tryit');
  await expect(page.getByText('Provisional · current period', { exact: true })).toBeVisible();
  await expect(page.locator('.ranking-period')).toContainText('28 Dec 2026, 00:00');
  await expect(page.locator('.ranking-period')).toContainText('4 Jan 2027, 00:00');
  await expect(page.locator('.ranking-period')).toContainText('Asia/Kolkata (IST)');
  await expect(page.locator('.ranking-period')).toContainText('Last refreshed');
  await page.getByRole('link', { name: 'Month', exact: true }).click();
  await expect(page.locator('.ranking-period')).toContainText('1 Dec 2026, 00:00');
  await page.getByRole('link', { name: 'Year', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Year leader · provisional' })).toBeVisible();
  await page.getByRole('link', { name: 'Previous year', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Year winner', exact: true })).toBeVisible();
  await expect(page.getByText('Closed period', { exact: true })).toBeVisible();
  await expect(page.locator('.year-winner')).toContainText('does not by itself earn a Winner badge');
  await page.getByRole('link', { name: 'Current year', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Year leader · provisional' })).toBeVisible();
  expect(fixture.requests.map(request => request.period)).toEqual(['week', 'month', 'year', 'year', 'year']);
});
test('Top in feed uses the board RPC and paginated server ranks', async ({ page, context }) => {
  const projects = await setupProjects(context, false);
  const fixture = await setup(context);
  await page.goto('/');
  await expect(page.getByText('No projects yet', { exact: true })).toBeVisible();
  const searches = projects.searches.length;
  await page.getByRole('link', { name: 'Top', exact: true }).click();
  await expect(page.locator('.ranking-list > li')).toHaveCount(20);
  await page.getByRole('link', { name: 'Next page', exact: true }).click();
  await expect(page.locator('.ranking-list > li')).toHaveCount(5);
  await expect(page.locator('.ranking-list > li').first()).toHaveAttribute('value', '21');
  await expect(page.getByRole('link', { name: 'Ranked 21', exact: true })).toBeVisible();
  expect(projects.searches.length).toBe(searches);
  expect(fixture.requests.map(request => request.page)).toEqual([0, 1]);
  expect(projects.repositoryReads).toBe(0);
  expect(projects.clickInputs).toEqual([]);
  await page.getByRole('link', { name: 'Recent', exact: true }).click();
  await expect(page.getByText('No projects yet', { exact: true })).toBeVisible();
});
test('focus refresh removes corrected results; failures clear them and retry recovers', async ({ page, context }) => {
  const fixture = await setup(context);
  await page.goto('/leaderboard');
  await expect(page.getByRole('link', { name: 'Ranked 1', exact: true })).toBeVisible();
  fixture.hidden = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('link', { name: 'Ranked 1', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Ranked 2', exact: true })).toBeVisible();
  fixture.fail = true;
  await page.getByRole('button', { name: 'Refresh rankings', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('could not be loaded');
  await expect(page.locator('.ranking-row')).toHaveCount(0);
  fixture.fail = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Ranked 2', exact: true })).toBeVisible();
});
test('empty closed period names no winner; invalid parameters fail without a request', async ({ page, context }) => {
  const fixture = await setup(context);
  await page.goto('/leaderboard?period=year&ago=2');
  await expect(page.getByRole('heading', { name: 'No scored projects in this period' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Year winner', exact: true })).toHaveCount(0);
  for (const query of ['ago=-1', 'period=day', 'page=5000', 'ago=1201', 'ago=0.5']) {
    await page.goto('/leaderboard?' + query);
    await expect(page.getByRole('alert')).toContainText('invalid');
  }
  expect(fixture.requests).toHaveLength(1);
});
for (const width of [320, 390, 768, 1440]) test(`ranking keyboard, literal text, layout and accessibility at ${String(width)}`, async ({ page, context }) => {
  await setup(context);
  await page.setViewportSize({ width, height: 1000 });
  await page.goto('/leaderboard');
  await expect(page.locator('.ranking-row')).toHaveCount(20);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.locator('.rankings script').count()).toBe(0);
  const month = page.getByRole('link', { name: 'Month', exact: true });
  await month.focus(); await page.keyboard.press('Enter');
  await expect(month).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.ranking-row')).toHaveCount(20);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  mkdirSync('/tmp/tryit-7b-evidence', { recursive: true });
  await page.screenshot({ path: `/tmp/tryit-7b-evidence/rankings-${String(width)}-${test.info().project.name}.png`, fullPage: true });
});
test('changing period preserves keyboard focus on its navigation link', async ({ page, context }) => {
  await setup(context);
  await page.goto('/leaderboard');
  await expect(page.locator('.ranking-row')).toHaveCount(20);
  const month = page.getByRole('link', { name: 'Month', exact: true });
  await month.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.ranking-period')).toContainText('1 Dec 2026, 00:00');
  await expect(month).toHaveAttribute('aria-current', 'page');
  await expect(month).toBeFocused();
});
