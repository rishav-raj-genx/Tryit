import { expect, type BrowserContext } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { communityRpc } from './community-evidence.ts';
import { isRecord } from '../supabase/functions/_shared/media-contracts.ts';
interface Options {
  readonly guest: BrowserContext;
  readonly owner: BrowserContext;
  readonly ownerId: string;
  readonly ownerToken: string;
  readonly peerId: string;
  readonly peerToken: string;
  readonly githubId: string;
  readonly sql: (query: string) => string;
}
export async function runRecognitionBrowserChecks(options: Options): Promise<void> {
  const { ownerId, peerId, sql } = options;
  if (![ownerId, peerId].every(id => /^[0-9a-f-]{36}$/.test(id))) throw new Error('Invalid native recognition actors.');
  const peerGithub = sql(`select github_id from private.accounts where auth_user_id='${peerId}';`).trim();
  if (!/^[1-9][0-9]{0,19}$/.test(peerGithub)) throw new Error('Missing native recognition peer.');
  const project = (n: number): string => '3c000000-0000-4000-8000-' + String(7900 + n).padStart(12, '0');
  const voter = (n: number): string => '7c000000-0000-4000-8000-' + String(7900 + n).padStart(12, '0');
  const github = (n: number): string => '900000000007' + String(900 + n);
  const guest = await options.guest.newPage(); const owner = await options.owner.newPage();
  const successor = await options.guest.newPage();
  try {
    for (let n = 1; n <= 12; n += 1) sql(`begin;
      insert into auth.users(id,raw_app_meta_data)values('${voter(n)}','{"provider":"github","providers":["github"]}');
      insert into auth.identities(id,user_id,provider,provider_id,identity_data)values(gen_random_uuid(),'${voter(n)}','github','${github(n)}','{"sub":"${github(n)}","user_name":"recognition-native-${String(n)}"}');
      insert into public.profiles(github_id,github_username,display_name)values('${github(n)}','recognition-native-${String(n)}','Synthetic recognition voter');
      insert into private.accounts(auth_user_id,github_id)values('${voter(n)}','${github(n)}');commit;`);
    for (let n = 1; n <= 6; n += 1) {
      const maker = n === 1 ? ownerId : peerId; const makerGithub = n === 1 ? options.githubId : peerGithub;
      sql(`insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,live_url,repository_url,repository_key,demo_key,first_published_at)
      values('${project(n)}','${maker}','${makerGithub}',sha256(convert_to('native-recognition-${maker}','UTF8')),'published','Synthetic native award ${String(n)}','Synthetic award fixture','Synthetic recognition history',
      'https://demo.example.com/native-award-${String(n)}','https://github.com/fixture/native-award-${String(n)}',sha256(convert_to('native-award-repo-${String(n)}','UTF8')),sha256(convert_to('native-award-demo-${String(n)}','UTF8')),
      (date_trunc('week',clock_timestamp()at time zone'Asia/Kolkata')-interval'7 days'+interval'1 hour')at time zone'Asia/Kolkata');`);
      for (let v = 1; v <= 13 - n; v += 1) sql(`begin;insert into private.vote_pairs(project_id,voter_id)values('${project(n)}','${voter(v)}');insert into private.vote_intervals(project_id,voter_id,cast_at)select '${project(n)}','${voter(v)}',first_published_at+interval'1 hour'from private.projects where id='${project(n)}';commit;`);
    }
    await guest.goto('http://127.0.0.1:4173/leaderboard?period=week&ago=1');
    const winningLink = (id: string) => guest.locator(`.award-card a[href="/p/${id}"]`);
    await expect(winningLink(project(1))).toBeVisible();
    await successor.goto('http://127.0.0.1:4173/u/' + peerGithub);
    await expect(successor.getByRole('button', { name: 'Refresh recognition', exact: true })).toBeVisible();
    await expect(successor.locator('.recognition .award-card')).toHaveCount(0);
    sql(`update private.projects set state='withdrawn'where id='${project(1)}';`);
    await guest.getByRole('button', { name: 'Refresh rankings', exact: true }).click();
    await expect(winningLink(project(1))).toHaveCount(0); await expect(winningLink(project(2))).toBeVisible();
    await successor.getByRole('button', { name: 'Refresh recognition', exact: true }).click();
    await expect(successor.locator(`.recognition .award-card a[href="/p/${project(2)}"]`)).toBeVisible();
    sql(`update private.projects set state='published'where id='${project(1)}';update private.accounts set status='suspended'where auth_user_id='${ownerId}';`);
    await guest.getByRole('button', { name: 'Refresh rankings', exact: true }).click(); await expect(winningLink(project(2))).toBeVisible();
    await successor.getByRole('button', { name: 'Refresh recognition', exact: true }).click(); await expect(successor.locator(`.recognition .award-card a[href="/p/${project(2)}"]`)).toBeVisible();
    sql(`update private.accounts set status='active'where auth_user_id='${ownerId}';`);
    await guest.getByRole('button', { name: 'Refresh rankings', exact: true }).click(); await expect(winningLink(project(1))).toBeVisible();
    await owner.goto('http://127.0.0.1:4173/u/' + options.githubId);
    await expect(owner.getByRole('region', { name: 'Your tier progress' })).toContainText('0 / 3');
    await expect(owner.locator(`.recognition .award-card a[href="/p/${project(1)}"]`)).toBeVisible();
    const own = await communityRpc(owner, options.ownerToken, 'get_maker_recognition', { input: { githubId: options.githubId, page: 0 } });
    const foreign = await communityRpc(owner, options.peerToken, 'get_maker_recognition', { input: { githubId: options.githubId, page: 0 } });
    expect(own.status).toBe(200); expect(foreign.status).toBe(200);
    if (!isRecord(own.value) || !isRecord(foreign.value)) throw new Error('Invalid native recognition response.');
    expect(own.value['progress']).not.toBeNull(); expect(foreign.value['progress']).toBeNull();
    await guest.goto('http://127.0.0.1:4173/u/' + options.githubId);
    await expect(guest.locator(`.recognition .award-card a[href="/p/${project(1)}"]`)).toBeVisible();
    await expect(guest.getByRole('region', { name: 'Your tier progress' })).toHaveCount(0);
    await guest.goto('http://127.0.0.1:4173/leaderboard?board=makers&period=week&ago=1');
    await expect(guest.getByRole('heading', { name: 'Maker rankings', exact: true })).toBeVisible();
    await expect(guest.locator('.ranking-row')).toHaveCount(2);
    const evidence = '/tmp/tryit-7c-evidence'; mkdirSync(evidence, { recursive: true });
    for (const width of [320, 1440]) { await owner.setViewportSize({ width, height: 1000 }); expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await owner.screenshot({ path: `${evidence}/native-owner-${String(width)}.png`, fullPage: true }); }
    writeFileSync(evidence + '/native-recognition.json', JSON.stringify({ actualLocalSqlHttp: true, makerBoard: true, sixHistoricalProjects: true, badgeWithdrawalSuccessor: true, badgeSuspensionSuccessor: true,
      reinstatementOriginalAward: true, profileProvenance: true, verifiedOwnerProgress: true, peerProgressDenied: true, guestProgressAbsent: true }, null, 2));
    process.stdout.write('Native recognition: shared maker board, closed-week badge/profile provenance, withdrawal/suspension successor, reinstatement and verified-owner-only progress passed.\n');
  } finally {
    const projects = Array.from({ length: 6 }, (_, n) => "'" + project(n + 1) + "'").join(',');
    const voters = Array.from({ length: 12 }, (_, n) => "'" + voter(n + 1) + "'").join(',');
    const githubIds = Array.from({ length: 12 }, (_, n) => "'" + github(n + 1) + "'").join(',');
    sql(`begin;update private.accounts set status='active'where auth_user_id='${ownerId}';update private.projects set state='deleted'where id in(${projects});delete from private.projects where id in(${projects});delete from auth.users where id in(${voters});delete from public.profiles where github_id in(${githubIds});commit;`);
    await guest.close(); await owner.close(); await successor.close();
  }
}
