import { expect, type BrowserContext } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
interface Options {
  readonly guest: BrowserContext;
  readonly project: string;
  readonly voter: string;
  readonly sql: (query: string) => string;
}
export async function runRankingBrowserChecks({ guest, project, voter, sql }: Options): Promise<void> {
  if (!/^[0-9a-f-]{36}$/.test(project) || !/^[0-9a-f-]{36}$/.test(voter)) throw new Error('Invalid synthetic ranking IDs.');
  const page = await guest.newPage();
  const requests: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/rpc/')) requests.push(new URL(request.url()).pathname); });
  const row = page.locator('.ranking-row').filter({ has: page.locator(`a[href="/p/${project}"]`) });
  try {
    expect(sql(`select count(*) from private.vote_intervals where project_id='${project}' and voter_id='${voter}' and removed_at is null and not invalidated;`).trim()).toBe('1');
    for (const period of ['week', 'month', 'year']) {
      await page.goto('http://127.0.0.1:4173/leaderboard?period=' + period);
      await expect(row).toContainText('1 eligible upvote');
      await expect(page.locator('.ranking-period')).toContainText('Asia/Kolkata (IST)');
      sql(`update private.projects set state='withdrawn' where id='${project}';`);
      await page.getByRole('button', { name: 'Refresh rankings', exact: true }).click();
      await expect(row).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'No scored projects in this period' })).toBeVisible();
      sql(`update private.projects set state='published' where id='${project}';`);
      await page.getByRole('button', { name: 'Refresh rankings', exact: true }).click();
      await expect(row).toContainText('1 eligible upvote');
    }
    sql(`update private.vote_intervals set invalidated=true where project_id='${project}' and voter_id='${voter}' and removed_at is null;`);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(row).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Year leader · provisional' })).toHaveCount(0);
    sql(`update private.vote_intervals set invalidated=false where project_id='${project}' and voter_id='${voter}' and removed_at is null;`);
    await page.getByRole('button', { name: 'Refresh rankings', exact: true }).click();
    await expect(row).toContainText('1 eligible upvote');
    await page.goto('http://127.0.0.1:4173/?sort=top');
    await expect(row).toContainText('1 eligible upvote');
    const rankingRequests = requests.filter(path => path === '/rest/v1/rpc/get_project_rankings').length;
    const statusRequests = requests.filter(path => path === '/rest/v1/rpc/get_operating_status').length;
    expect(rankingRequests).toBeGreaterThan(10);
    expect(statusRequests).toBeGreaterThan(0);
    expect(requests.every(path => ['/rest/v1/rpc/get_project_rankings','/rest/v1/rpc/get_operating_status'].includes(path))).toBe(true);
    const evidence = '/tmp/tryit-7b-evidence';
    mkdirSync(evidence, { recursive: true });
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `${evidence}/native-top-${String(width)}.png`, fullPage: true });
    }
    writeFileSync(evidence + '/native-rankings.json', JSON.stringify({ actualLocalSqlHttp: true, guest: true, weekMonthYear: true, withdrawalReturnAllPeriods: true,
      fraudCorrectionAndReversal: true, feedTopSameRpc: true, noPerRowRpc: true, rankingRequests, operatingStatusRequests: statusRequests }, null, 2));
    process.stdout.write('Native rankings: guest week/month/year boards, withdrawal/return, invalidation/reversal, feed Top and one shared RPC without per-row reads passed.\n');
  } finally {
    sql(`update private.projects set state='published' where id='${project}';update private.vote_intervals set invalidated=false where project_id='${project}' and voter_id='${voter}' and removed_at is null;`);
    await page.close();
  }
}
