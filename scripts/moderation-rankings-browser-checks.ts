import { expect, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { communityRpc } from './community-evidence.ts';
import { isRecord } from '../supabase/functions/_shared/media-contracts.ts';
function required<T>(value: T | undefined): T { if (value === undefined) throw new Error('Missing synthetic fixture value.'); return value; }
interface Options { readonly guest: BrowserContext; readonly owner: BrowserContext; readonly peer: BrowserContext; readonly ownerId: string; readonly peerId: string; readonly peerToken: string; readonly githubId: string; readonly sql: (query: string) => string }
interface Hold { readonly caseId: string; readonly restrictionId: string }
type Kind = 'week' | 'month' | 'year';
export async function runModerationRankingBrowserChecks(options: Options): Promise<void> {
  const { sql, ownerId, peerId } = options;
  if (![ownerId, peerId].every(id => /^[0-9a-f-]{36}$/.test(id))) throw new Error('Invalid ranking matrix actors.');
  const peerGithub = sql(`select github_id from private.accounts where auth_user_id='${peerId}';`).trim();
  const activated = sql(`select activated_at from private.accounts where auth_user_id='${ownerId}';`).trim();
  if (!/^[0-9]+$/.test(peerGithub) || !/^[0-9 :.+-]+$/.test(activated)) throw new Error('Invalid matrix identity/time.');
  const id = (n: number): string => '4b000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const admin = await options.peer.newPage(); const owner = await options.owner.newPage(); const successor = await options.guest.newPage();
  const boards: { page: Page; ago: number; makers: boolean }[] = [];
  const receipts: { kind: Kind; stage: string; winner: string }[] = [];
  let stage = 'seed';
  const decision = async (action: 'hide' | 'remove' | 'restore' | 'suspend' | 'reinstate', target: string, hold?: Hold, kind = 'project', caseId?: string): Promise<Hold> => {
    const revision = Number(sql(kind === 'account' ? `select moderation_revision from private.accounts where auth_user_id='${target}';` : `select revision from private.projects where id='${target}';`));
    const chosen = hold?.caseId ?? caseId ?? null;
    const caseRevision = chosen ? Number(sql(`select revision from private.report_cases where id='${chosen}';`)) : null;
    const result = await communityRpc(admin, options.peerToken, 'admin_moderate', { input: { action, targetType: kind, targetId: target, caseId: chosen, restrictionId: hold?.restrictionId ?? null,
      expectedRevision: revision, expectedCaseRevision: caseRevision, reasonCode: 'spam', reason: 'Synthetic ranking closeout review; independent explicit restriction', confirmation: action.toUpperCase(), correlationId: crypto.randomUUID() } });
    expect(result.status).toBe(200);
    if (!isRecord(result.value) || typeof result.value['caseId'] !== 'string' || typeof result.value['restrictionId'] !== 'string') throw new Error('Missing matrix case receipt.');
    return { caseId: result.value['caseId'], restrictionId: result.value['restrictionId'] };
  };
  try {
    mkdirSync('/tmp/tryit-7e-evidence', { recursive: true });
    expect(sql(`select count(distinct v.voter_id)from private.vote_intervals v join private.projects p on p.id=v.project_id where p.owner_id='${ownerId}'and p.state='published'and p.visibility='visible'and v.removed_at is null and not v.invalidated and v.voter_id<>p.owner_id;`).trim()).toBe('1');
    sql(`begin;update private.accounts set activated_at='2020-01-01T00:00Z'where auth_user_id='${ownerId}';
select private.operator_change_account('${peerId}','role','admin','Synthetic ranking matrix native admin');
insert into auth.users(id,raw_app_meta_data)select ('7b000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'{"provider":"github","providers":["github"]}'from generate_series(101,160)n;
insert into auth.identities(id,user_id,provider,provider_id,identity_data)select gen_random_uuid(),('7b000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'github','900000000002'||lpad(n::text,4,'0'),jsonb_build_object('sub','900000000002'||lpad(n::text,4,'0'),'user_name','matrix-native-'||n)from generate_series(101,160)n;
insert into public.profiles(github_id,github_username,display_name)select '900000000002'||lpad(n::text,4,'0'),'matrix-native-'||n,'Synthetic matrix voter'from generate_series(101,160)n;
insert into private.accounts(auth_user_id,github_id)select ('7b000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'900000000002'||lpad(n::text,4,'0')from generate_series(101,160)n;commit;`);
    await admin.goto('http://127.0.0.1:4173/u/' + peerGithub);
    for (const kind of ['week', 'month', 'year'] as const) {
      stage = kind + ' seed';
      sql(`begin;insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,live_url,repository_url,repository_key,demo_key,first_published_at)
select ('4b000000-0000-4000-8000-'||lpad((ago*10+n)::text,12,'0'))::uuid,case when n=1 then '${ownerId}'else '${peerId}'end::uuid,case when n=1 then '${options.githubId}'else '${peerGithub}'end,sha256(convert_to('matrix-native-'||case when n=1 then '${ownerId}'else '${peerId}'end,'UTF8')),
'published','Matrix ${kind} '||ago||'/'||n,'Synthetic matrix','Synthetic native rank correction','https://demo.example.com/matrix-'||ago||'-'||n,'https://github.com/fixture/matrix-'||ago||'-'||n,sha256(convert_to('matrix-repo-'||ago||'-'||n,'UTF8')),sha256(convert_to('matrix-demo-'||ago||'-'||n,'UTF8')),
(date_trunc('${kind}',clock_timestamp()at time zone'Asia/Kolkata')-ago*interval'1 ${kind}')at time zone'Asia/Kolkata'from generate_series(0,1)ago cross join generate_series(1,6)n;
insert into private.projects(id,owner_id,maker_github_id,maker_key,state,title,tagline,description,live_url,repository_url,repository_key,demo_key,first_published_at)
values('${id(99)}','${ownerId}','${options.githubId}',sha256(convert_to('matrix-native-${ownerId}','UTF8')),'published','Matrix tier support','Synthetic tier','Synthetic lifetime evidence','https://demo.example.com/matrix-tier','https://github.com/fixture/matrix-tier',sha256(convert_to('matrix-tier-repo','UTF8')),sha256(convert_to('matrix-tier-demo','UTF8')),
(date_trunc('${kind === 'year' ? 'year' : 'month'}',clock_timestamp()at time zone'Asia/Kolkata')-interval'${kind === 'year' ? '2 years' : '2 months'}')at time zone'Asia/Kolkata');
insert into private.vote_pairs(project_id,voter_id)select p.id,('7b000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid from private.projects p cross join lateral generate_series(101,case when p.id='${id(99)}'then 115 else 161-right(p.id::text,1)::integer end)n where p.id::text like'4b000000-%';
insert into private.vote_intervals(project_id,voter_id,cast_at)select v.project_id,v.voter_id,p.first_published_at from private.vote_pairs v join private.projects p on p.id=v.project_id where p.id::text like'4b000000-%';
insert into private.comments(id,project_id,author_id,body,created_at,updated_at)select gen_random_uuid(),p.id,('7b000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'Synthetic matrix tier feedback',p.first_published_at,p.first_published_at from private.projects p cross join generate_series(101,103)n where p.id in('${id(1)}','${id(11)}','${id(99)}');commit;`);
      for (const ago of [0, 1]) for (const makers of [false, true]) { const page = await options.guest.newPage(); boards.push({ page, ago, makers }); await page.goto(`http://127.0.0.1:4173/leaderboard?period=${kind}&ago=${String(ago)}${makers ? '&board=makers' : ''}`); }
      await owner.goto('http://127.0.0.1:4173/u/' + options.githubId); await successor.goto('http://127.0.0.1:4173/u/' + peerGithub);
      const snapshot = async (label: string, primary: boolean, unavailable = false): Promise<void> => {
        stage = kind + ' ' + label;
        for (const board of boards) {
          stage = kind + ' ' + label + (board.makers ? ' Makers ' : ' Projects ') + String(board.ago);
          await board.page.getByRole('button', { name: 'Refresh rankings', exact: true }).click();
          if (board.makers) {
            // The earlier native project has one additional current-period supporter.
            const first = board.page.locator('.ranking-row').first(); await expect(first).toContainText(primary ? (board.ago === 0 ? '61 distinct supporters' : '60 distinct supporters') : '59 distinct supporters');
            await expect(first.locator(`a[href="/u/${primary ? options.githubId : peerGithub}"]`).first()).toBeVisible();
          } else {
            const expected = id(board.ago * 10 + (primary ? 1 : 2));
            await expect(board.page.locator('.ranking-row').first().locator(`a[href="/p/${expected}"]`)).toBeVisible();
            if (board.ago === 1) await expect(board.page.locator(`.award-card a[href="/p/${expected}"]`)).toBeVisible();
            else await expect(board.page.locator('.ranking-period')).toContainText('Provisional');
          }
        }
        stage = kind + ' ' + label + ' profiles';
        for (const page of [owner, successor]) { const refresh = page.getByRole('button', { name: 'Refresh recognition', exact: true }); if (await refresh.count()) await refresh.click(); }
        if (unavailable) { await owner.reload(); await expect(owner.locator('.recognition')).toHaveCount(0); }
        else { if (await owner.locator('.recognition').count() === 0) await owner.reload(); await expect(owner.locator('.recognition .tier-label')).toHaveText(primary ? 'Green · Established' : 'Purple · Maker'); }
        const awardLink = (page: Page, project: number) => page.locator('.recognition .award-card').filter({ has: page.getByRole('heading', { name: kind.slice(0, 1).toUpperCase() + kind.slice(1) + ' Winner', exact: true }) }).locator(`a[href="/p/${id(project)}"]`);
        if (primary) { await expect(awardLink(owner, 11).first()).toBeVisible(); await expect(awardLink(successor, 12)).toHaveCount(0); }
        else { await expect(awardLink(owner, 11)).toHaveCount(0); await expect(awardLink(successor, 12).first()).toBeVisible(); }
        expect(sql(`select count(*)from private.vote_intervals v join private.projects p on p.id=v.project_id where p.id in('${id(1)}','${id(11)}')and not v.invalidated;`).trim()).toBe('120');
        receipts.push({ kind, stage: label, winner: primary ? 'A' : 'B' });
      };
      await snapshot('initial current and historical', true);
      const reportHolds: Hold[] = [];
      for (const target of [id(1), id(11)]) {
        const requestId = crypto.randomUUID(); const report = await communityRpc(admin, options.peerToken, 'submit_report', { input: { requestId, targetType: 'project', targetId: target, category: 'spam', context: 'Synthetic native ranking report review' } }); expect(report.status).toBe(200);
        const caseId = sql(`select case_id from private.report_receipts where request_id='${requestId}';`).trim();
        expect((await communityRpc(admin, options.peerToken, 'admin_report_case', { case_id: caseId })).status).toBe(200);
        reportHolds.push(await decision('remove', target, undefined, 'project', caseId));
      }
      await snapshot('report-led removal', false);
      for (let n = 0; n < 2; n += 1) await decision('restore', id(n * 10 + 1), required(reportHolds[n]));
      await snapshot('report-led restoration', true);
      const a: Hold[] = []; const b: Hold[] = [];
      for (const target of [id(1), id(11)]) { a.push(await decision('hide', target)); b.push(await decision('remove', target)); }
      expect(sql(`select count(*)from private.report_receipts where case_id in('${required(a[0]).caseId}','${required(a[1]).caseId}','${required(b[0]).caseId}','${required(b[1]).caseId}');`).trim()).toBe('0');
      await snapshot('direct independent takedowns', false);
      for (let n = 0; n < 2; n += 1) await decision('restore', id(n * 10 + 1), required(a[n]));
      await snapshot('release A preserves B', false);
      for (let n = 0; n < 2; n += 1) await decision('restore', id(n * 10 + 1), required(b[n]));
      await snapshot('release B restores', true);
      const accountHold = await decision('suspend', ownerId, undefined, 'account'); await snapshot('maker suspended', false, true);
      const projectHolds = [await decision('hide', id(1)), await decision('hide', id(11))];
      await decision('reinstate', ownerId, accountHold, 'account'); await snapshot('account reinstatement preserves project hold', false);
      for (let n = 0; n < 2; n += 1) await decision('restore', id(n * 10 + 1), required(projectHolds[n]));
      await snapshot('maker and project reinstated', true);
      await owner.setViewportSize({ width: 320, height: 1000 }); await owner.screenshot({ path: '/tmp/tryit-7e-evidence/native-' + kind + '-profile-320.png', fullPage: true });
      const past = boards.find(board => !board.makers && board.ago === 1); if (!past) throw new Error('Missing historical capture page.');
      await past.page.setViewportSize({ width: 1440, height: 1000 }); await past.page.screenshot({ path: '/tmp/tryit-7e-evidence/native-' + kind + '-history-1440.png', fullPage: true });
      for (const board of boards) await board.page.close(); boards.length = 0;
      sql(`begin;delete from private.moderation_events where target_id::text like'4b000000-%'or target_id='${ownerId}';delete from private.moderation_restrictions where target_id::text like'4b000000-%'or target_id='${ownerId}';delete from private.report_receipts where case_id in(select id from private.report_cases where target_id::text like'4b000000-%'or target_id='${ownerId}');delete from private.report_cases where target_id::text like'4b000000-%'or target_id='${ownerId}';update private.projects set state='deleted'where id::text like'4b000000-%';delete from private.projects where id::text like'4b000000-%';commit;`);
    }
    mkdirSync('/tmp/tryit-7e-evidence', { recursive: true }); writeFileSync('/tmp/tryit-7e-evidence/native-moderation-rankings.json', JSON.stringify({ scoringVersion: 1, actualLocalSqlHttp: true, receipts }, null, 2));
    process.stdout.write('Native E6 rankings: all three current/past project/maker boards, report-led and receipt-free direct corrections, independent restores, profile badge/tier succession and suspension/reinstatement passed.\n');
  } catch (error: unknown) {
    writeFileSync('/tmp/tryit-7e-evidence/native-matrix-failure.json', JSON.stringify({ stage, message: error instanceof Error ? error.message : 'Unknown failure', boards: await Promise.all(boards.map(async board => ({ ago: board.ago, makers: board.makers, rows: await board.page.locator('.ranking-row').allTextContents(), alerts: await board.page.getByRole('alert').allTextContents() }))), ownerTier: await owner.locator('.recognition .tier-label').allTextContents() }, null, 2));
    throw new Error('Native ranking matrix stage ' + stage + ' failed', { cause: error });
  }
  finally {
    for (const board of boards) await board.page.close();
    sql(`begin;delete from private.moderation_events where target_id::text like'4b000000-%'or target_id='${ownerId}';delete from private.moderation_restrictions where target_id::text like'4b000000-%'or target_id='${ownerId}';delete from private.report_receipts where case_id in(select id from private.report_cases where target_id::text like'4b000000-%'or target_id='${ownerId}');delete from private.report_cases where target_id::text like'4b000000-%'or target_id='${ownerId}';update private.projects set state='deleted'where id::text like'4b000000-%';delete from private.projects where id::text like'4b000000-%';delete from auth.users where id::text like'7b000000-%';delete from public.profiles where github_id like'900000000002%';update private.accounts set activated_at='${activated}',status='active'where auth_user_id='${ownerId}';update private.accounts set role='member'where auth_user_id='${peerId}';delete from private.account_operator_events where reason='Synthetic ranking matrix native admin';commit;`);
    await owner.close(); await successor.close(); await admin.close();
  }
}
