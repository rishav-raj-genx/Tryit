import { test, expect } from './fixtures';
import { makerId, origin, setupProjects } from './projects-fixture';
import type { ProjectBoard, RankedProject, RankingPeriod } from '../src/features/rankings/contracts';
import type { MakerBoard } from '../src/features/rankings/makers';
import type { MakerRecognition } from '../src/features/recognition/contracts';
import { record } from '../src/features/projects/queries';
const windows: Readonly<Record<RankingPeriod, readonly [string, string]>> = {
  week: ['2026-12-27T18:30:00Z', '2027-01-03T18:30:00Z'], month: ['2026-11-30T18:30:00Z', '2026-12-31T18:30:00Z'], year: ['2025-12-31T18:30:00Z', '2026-12-31T18:30:00Z'],
};
for (const kind of ['week', 'month', 'year'] as const) for (const ago of [0, 1]) test(`${kind} ${ago ? 'past' : 'live'} cached boards and profile reconcile independent causes and terminal closure`, async ({ page, context }) => {
  await setupProjects(context, false);
  let restrictions = 0; let closed = false;
  const dates = windows[kind]; const primary = '30000000-0000-4000-8000-000000000003'; const secondary = '30000000-0000-4000-8000-000000000004';
  await context.route(origin + '/rest/v1/rpc/get_*rankings', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const body: unknown = route.request().postDataJSON(); if (!record(body) || !record(body['input'])) throw new Error('Missing board input');
    const input = body['input']; if (input['period'] !== kind || input['offset'] !== ago) throw new Error('Unexpected period');
    const suppressed = closed || restrictions > 0;
    const row: RankedProject = { rank: 1, projectId: suppressed ? secondary : primary, title: suppressed ? 'Successor' : 'Original winner', tagline: 'Synthetic correction', votes: suppressed ? 55 : 60,
      firstPublishedAt: dates[0], makerGithubId: suppressed ? '900000000000002' : makerId, makerGithubUsername: suppressed ? 'peer-maker' : 'fixture-maker', makerDisplayName: suppressed ? 'Peer' : 'Fixture maker' };
    const rows: RankedProject[] = Array.from({ length: suppressed ? 5 : 6 }, (_, n) => ({ ...row, rank: n + 1, projectId: `30000000-0000-4000-8000-${String(n + (suppressed ? 4 : 3)).padStart(12, '0')}`, title: n === 0 ? row.title : 'Other ' + String(n), votes: n === 0 ? row.votes : row.votes - n * 5 }));
    const board: ProjectBoard = { scoringVersion: 1, asOf: ago ? '2027-01-04T00:00:00Z' : kind === 'week' ? '2026-12-29T00:00:00Z' : kind === 'month' ? '2026-12-02T00:00:00Z' : '2026-01-02T00:00:00Z', timeZone: 'Asia/Kolkata', page: 0, nextPage: null, total: suppressed ? 5 : 6,
      period: { kind, offset: ago, startsAt: dates[0], endsAt: dates[1], closed: ago === 1, previous: ago + 1, next: ago ? 0 : null }, projects: rows, winner: rows[0] ?? null,
      award: ago ? { type: kind, startsAt: dates[0], endsAt: dates[1], projectId: row.projectId, title: row.title, votes: row.votes, scoredProjects: suppressed ? 5 : 6 } : null };
    const makers: MakerBoard = { ...board, total: 1, makers: [{ rank: 1, supporters: row.votes, fiveSupportProjects: 1, firstPublishedAt: dates[0], makerGithubId: row.makerGithubId, makerGithubUsername: row.makerGithubUsername,
      makerDisplayName: row.makerDisplayName, tier: suppressed ? 'purple' : 'green', projects: [{ projectId: row.projectId, title: row.title, votes: row.votes }] }] };
    await route.fulfill({ json: route.request().url().includes('get_maker_rankings') ? makers : board, headers });
  });
  await context.route(origin + '/rest/v1/rpc/get_maker_recognition', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const value: MakerRecognition | null = closed ? null : { githubId: makerId, asOf: '2027-01-04T00:00:00Z', page: 0, nextPage: null, totalAwards: restrictions || !ago ? 0 : 1, progress: null, tier: restrictions ? 'purple' : 'green',
      awards: restrictions || !ago ? [] : [{ type: kind, startsAt: dates[0], endsAt: dates[1], projectId: primary, title: 'Original winner', votes: 60, scoredProjects: 6 }] };
    await route.fulfill({ json: value, headers });
  });
  const maker = await context.newPage(); const profile = await context.newPage();
  await page.goto(`/leaderboard?period=${kind}&ago=${String(ago)}`); await maker.goto(`/leaderboard?board=makers&period=${kind}&ago=${String(ago)}`); await profile.goto('/u/' + makerId);
  const refresh = async (suppressed: boolean): Promise<void> => {
    await page.getByRole('button', { name: 'Refresh rankings', exact: true }).click(); await maker.getByRole('button', { name: 'Refresh rankings', exact: true }).click();
    await expect(page.locator('.ranking-row').first()).toContainText(suppressed ? 'Successor' : 'Original winner');
    await expect(maker.locator('.ranking-row').first()).toContainText(suppressed ? '55 distinct supporters' : '60 distinct supporters');
    if (ago) await expect(page.locator('.award-card')).toContainText(suppressed ? 'Successor' : 'Original winner'); else await expect(page.locator('.award-card')).toHaveCount(0);
    await profile.getByRole('button', { name: 'Refresh recognition', exact: true }).click();
    if (closed) await expect(profile.locator('.recognition .tier-label')).toHaveCount(0);
    else { await expect(profile.locator('.recognition .tier-label')).toHaveText(suppressed ? 'Purple · Maker' : 'Green · Established'); await expect(profile.locator('.recognition .award-card')).toHaveCount(suppressed || !ago ? 0 : 1); }
    await expect(profile.getByRole('region', { name: 'Your tier progress' })).toHaveCount(0);
  };
  await expect(profile.locator('.recognition .tier-label')).toHaveText('Green · Established');
  restrictions = 2; await refresh(true); restrictions = 1; await refresh(true); restrictions = 0; await refresh(false);
  closed = true; await refresh(true); restrictions = 0; await page.getByRole('button', { name: 'Refresh rankings', exact: true }).click(); await expect(page.locator('.ranking-row').first()).toContainText('Successor');
  await maker.close(); await profile.close();
});
