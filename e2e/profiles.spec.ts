import { expect, test, type BrowserContext } from './fixtures';
import AxeBuilder from '@axe-core/playwright';

const origin = 'https://abcdefghijklmnopqrst.supabase.co';
const firstId = '900000000000001';
const secondId = '900000000000002';
interface FixtureProfile { displayName: string; readonly githubId: string; readonly githubUsername: string; revision: number }
interface Fixture {
  readonly profiles: Readonly<Record<string, FixtureProfile>>;
  readonly saveInputs: unknown[];
  failRead: boolean;
  hidden: boolean;
  loseSaveReply: boolean;
  ownReads: number;
  authWrites: number;
}
interface NameInput { readonly displayName: string; readonly expectedRevision: number }
function isNameInput(value: unknown): value is NameInput {
  return typeof value === 'object' && value !== null && 'displayName' in value && typeof value.displayName === 'string'
    && 'expectedRevision' in value && typeof value.expectedRevision === 'number';
}
async function setup(context: BrowserContext, member: boolean): Promise<Fixture> {
  const fixture: Fixture = { profiles: {
    [firstId]: { displayName: 'Shared fixture name', githubId: firstId, githubUsername: 'fixture-maker-a', revision: 0 },
    [secondId]: { displayName: 'Shared fixture name', githubId: secondId, githubUsername: 'fixture-maker-b', revision: 0 },
  }, saveInputs: [], hidden: false, failRead: false, loseSaveReply: false, ownReads: 0, authWrites: 0 };
  if (member) {
    const expires = Math.floor(Date.now() / 1000) + 3600;
    const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', created_at: '2026-12-15T00:00:00Z', app_metadata: { provider: 'github', providers: ['github'] }, user_metadata: {} };
    const token = [Buffer.from('{"alg":"HS256"}').toString('base64url'), Buffer.from(JSON.stringify({ sub: user.id, exp: expires, role: 'authenticated' })).toString('base64url'), Buffer.from('synthetic-signature').toString('base64url')].join('.');
    await context.addInitScript((session) => { localStorage.setItem('tryit.auth', JSON.stringify(session)); }, { access_token: token, refresh_token: 'synthetic-refresh', expires_at: expires, expires_in: 3600, token_type: 'bearer', user });
  }
  await context.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const own = fixture.profiles[firstId];
    if (!own) throw new Error('Missing profile fixture.');
    const editable = () => ({ profile: { displayName: own.displayName, githubId: own.githubId, githubUsername: own.githubUsername }, revision: own.revision });
    if (url.pathname === '/rest/v1/profiles') {
      expect(url.searchParams.get('select')).toBe('display_name,github_id,github_username');
      expect(url.searchParams.get('limit')).toBe('1');
      if (fixture.failRead) { await route.fulfill({ status: 503, json: {}, headers }); return; }
      const profile = fixture.profiles[(url.searchParams.get('github_id') ?? '').replace('eq.', '')];
      await route.fulfill({ json: profile && !fixture.hidden ? [{ display_name: profile.displayName, github_id: profile.githubId, github_username: profile.githubUsername, email: 'synthetic-private' }] : [], headers }); return;
    }
    if (url.pathname === '/rest/v1/rpc/activate_github_account') {
      await route.fulfill({ json: { status: 'active', profile: editable().profile }, headers }); return;
    }
    if (url.pathname === '/rest/v1/rpc/get_own_profile') {
      fixture.ownReads += 1;
      expect(route.request().headers()['authorization']).toMatch(/^Bearer /);
      await route.fulfill({ json: editable(), headers }); return;
    }
    if (url.pathname === '/rest/v1/rpc/update_display_name') {
      const body: unknown = route.request().postDataJSON();
      if (typeof body !== 'object' || body === null || !('input' in body) || !isNameInput(body.input)) throw new Error('Unexpected profile mutation shape.');
      const input = body.input; fixture.saveInputs.push(input);
      expect(Object.keys(input).sort()).toEqual(['displayName', 'expectedRevision']);
      if (input.expectedRevision !== own.revision) { await route.fulfill({ status: 409, json: { code: '40001', message: 'synthetic-private' }, headers }); return; }
      own.displayName = input.displayName; own.revision += 1;
      if (fixture.loseSaveReply) { fixture.loseSaveReply = false; await route.abort('failed'); return; }
      await route.fulfill({ json: editable(), headers }); return;
    }
    if (url.pathname.startsWith('/auth/')) { fixture.authWrites += 1; throw new Error('Profile editing attempted an Auth request.'); }
    await route.fallback();
  });
  return fixture;
}

test('guest deep links show distinct same-name profiles and trusted GitHub identity', async ({ page, context }) => {
  const fixture = await setup(context, false);
  for (const [id, username] of [[firstId, 'fixture-maker-a'], [secondId, 'fixture-maker-b']] as const) {
    await page.goto(`/u/${id}`); await page.reload();
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Shared fixture name', exact: true })).toBeVisible();
    await expect(main.getByRole('link', { name: `@${username}` })).toHaveAttribute('href', `https://github.com/${username}`);
    await expect(main.getByText(id, { exact: true })).toBeVisible();
    await expect(main.getByRole('link', { name: 'Edit display name' })).toHaveCount(0);
    expect(await main.innerText()).not.toContain('synthetic-private');
  }
  await page.goto('/u/not-a-numeric-id'); await expect(page.getByRole('heading', { name: 'Profile not found' })).toBeVisible();
  await page.goto('/u/900000000009999'); await expect(page.getByRole('heading', { name: 'Profile not found' })).toBeVisible();
  fixture.failRead = true;
  await page.goto(`/u/${firstId}`); await expect(page.getByRole('alert')).toContainText('could not be loaded');
  fixture.failRead = false; await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Shared fixture name', exact: true })).toBeVisible();
  expect(fixture.ownReads).toBe(0); expect(fixture.saveInputs).toHaveLength(0);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
});

test('owner editing validates Unicode boundaries and escapes HTML without changing trusted identity or Auth', async ({ page, context }) => {
  const fixture = await setup(context, true);
  await page.goto('/profile'); await expect(page.getByText(`GitHub ID ${firstId}`, { exact: true })).toBeVisible();
  expect(fixture.ownReads).toBe(0);
  await page.getByRole('region', { name: 'Your account' }).getByRole('link', { name: 'Shared fixture name' }).click();
  const main = page.getByRole('main');
  await main.getByRole('link', { name: 'Edit display name' }).click();
  const input = main.getByRole('textbox', { name: 'Display name' });
  await expect(input).toHaveValue('Shared fixture name');
  for (const invalid of [' \t ', '\u00a0\u2003', 'a'.repeat(81)]) {
    await input.fill(invalid); await main.getByRole('button', { name: 'Save display name', exact: true }).click();
    await expect(main.getByRole('alert')).toContainText('1–80');
  }
  expect(fixture.saveInputs).toHaveLength(0);
  for (const value of ['x', '🚀'.repeat(80), 'e\u0301\u00a0name', '<img src=x onerror=alert(1)>']) {
    await input.fill(value); await main.getByRole('button', { name: 'Save display name', exact: true }).click();
    await expect(main.getByRole('status')).toContainText('Display name saved');
    await expect(input).toHaveValue(value.normalize('NFC').replace(/\s+/gu, ' ').trim());
    await expect(main.getByText(firstId, { exact: true })).toBeVisible();
    await expect(main.getByRole('link', { name: '@fixture-maker-a' })).toBeVisible();
  }
  expect(fixture.authWrites).toBe(0); await expect(main.getByRole('textbox')).toHaveCount(1);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
  await main.getByRole('link', { name: 'View public profile' }).click();
  await expect(page).toHaveURL(`http://127.0.0.1:4173/u/${firstId}`);
  await expect(main.getByRole('heading', { name: '<img src=x onerror=alert(1)>', exact: true })).toBeVisible();
  await expect(main.locator('img,script')).toHaveCount(0);
  for (const width of [320, 1440]) { await page.setViewportSize({ width, height: 900 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); }
});

test('competing tabs preserve the losing draft and require a fresh revision before retry', async ({ page, context }) => {
  const fixture = await setup(context, true); const second = await context.newPage();
  for (const tab of [page, second]) { await tab.goto('/settings'); await expect(tab.getByRole('textbox', { name: 'Display name' })).toHaveValue('Shared fixture name'); }
  await page.getByRole('textbox', { name: 'Display name' }).fill('First saved name');
  await second.getByRole('textbox', { name: 'Display name' }).fill('Losing draft');
  await page.getByRole('button', { name: 'Save display name', exact: true }).click();
  await expect(page.getByRole('main').getByRole('status')).toContainText('Display name saved');
  await second.getByRole('button', { name: 'Save display name', exact: true }).click();
  await expect(second.getByRole('alert')).toContainText('newer name was saved');
  await expect(second.getByRole('textbox', { name: 'Display name' })).toHaveValue('Losing draft');
  await expect(second.getByRole('button', { name: 'Save display name', exact: true })).toBeDisabled();
  expect(fixture.profiles[firstId]?.displayName).toBe('First saved name');
  await second.getByRole('button', { name: 'Load latest saved name' }).click();
  await expect(second.getByRole('textbox', { name: 'Display name' })).toHaveValue('First saved name');
  await second.getByRole('textbox', { name: 'Display name' }).fill('Confirmed revision name');
  await second.getByRole('button', { name: 'Save display name', exact: true }).click();
  await expect(second.getByRole('main').getByRole('status')).toContainText('Display name saved');
  expect(fixture.profiles[firstId]?.revision).toBe(2);
});

test('peer profiles have no editor and an unconfirmed save is reconciled without overwriting it', async ({ page, context }) => {
  const fixture = await setup(context, true);
  await page.goto(`/u/${secondId}`);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Shared fixture name', exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Edit display name' })).toHaveCount(0);
  await page.goto('/settings'); const input = page.getByRole('textbox', { name: 'Display name' });
  await expect(input).toHaveValue('Shared fixture name');
  fixture.loseSaveReply = true;
  await input.fill('Unconfirmed fixture'); await page.getByRole('button', { name: 'Save display name', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('could not be confirmed');
  await expect(input).toHaveValue('Unconfirmed fixture');
  await page.getByRole('button', { name: 'Load latest saved name' }).click();
  await expect(page.getByRole('main').getByRole('status')).toContainText('Latest saved name loaded');
  await expect(input).toHaveValue('Unconfirmed fixture');
  await expect(page.getByRole('button', { name: 'Save display name', exact: true })).toBeDisabled();
  expect(fixture.saveInputs).toHaveLength(1); expect(fixture.profiles[secondId]?.revision).toBe(0); expect(fixture.authWrites).toBe(0);
});

test('stalled public profile requests time out with a retry instead of trapping the route', async ({ page, context }) => {
  await setup(context, false);
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (duration: number): AbortSignal => {
      if (duration === 10_000) document.documentElement.dataset.requestDeadline = 'observed';
      return timeout(duration === 10_000 ? 50 : duration);
    };
  });
  let requested = 0;
  await page.route(`${origin}/rest/v1/profiles?**`, () => { requested += 1; });
  await page.goto(`/u/${firstId}`);
  await expect(page.getByRole('alert').filter({ hasText: 'The profile could not be loaded.' })).toBeVisible({ timeout: 1000 });
  expect(requested).toBe(1);
  await expect(page.locator('html')).toHaveAttribute('data-request-deadline', 'observed');
  await expect(page.locator('.prose').filter({ hasText: 'The profile could not be loaded.' }).getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
});


test('visibility refresh removes a restricted maker and restores only after a fresh eligible read', async ({ page, context }) => {
  const fixture = await setup(context, false);
  await page.goto(`/u/${firstId}`);
  const heading = page.getByRole('heading', { name: 'Shared fixture name', exact: true });
  await expect(heading).toBeVisible();
  fixture.hidden = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('heading', { name: 'Profile not found', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '@fixture-maker-a' })).toHaveCount(0);
  fixture.hidden = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(heading).toBeVisible();
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
