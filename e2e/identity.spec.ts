import { expect, test, type BrowserContext } from './fixtures';

const origin = 'https://abcdefghijklmnopqrst.supabase.co';
interface ProviderFixture {
  readonly verifiers: string[];
  readonly challenges: string[];
  readonly grants: string[];
  readonly account: { status: 'active'; profile: { displayName: string; githubId: string; githubUsername: string } };
  rejectExchange: boolean;
  restricted: boolean;
}
async function provider(context: BrowserContext): Promise<ProviderFixture> {
  const fixture: ProviderFixture = { verifiers: [], challenges: [], grants: [],
    account: { status: 'active', profile: { displayName: 'Shared fixture name', githubId: '900000000000001', githubUsername: 'fixture-maker-a' } },
    rejectExchange: false, restricted: false };
  const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated',
    created_at: '2026-12-15T00:00:00Z', app_metadata: { provider: 'github', providers: ['github'] },
    user_metadata: { role: 'admin', email: 'synthetic-private-contact' }, email: 'synthetic-private-contact' };
  await context.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    if (url.pathname === '/auth/v1/authorize') {
      expect(url.searchParams.get('provider')).toBe('github');
      expect(url.searchParams.get('code_challenge_method')?.toLowerCase()).toBe('s256');
      expect(url.searchParams.has('scopes')).toBe(false);
      expect(url.searchParams.get('redirect_to')).toBe('http://127.0.0.1:4173/auth/callback');
      fixture.challenges.push(url.searchParams.get('code_challenge') ?? '');
      await route.fulfill({ body: '<title>Synthetic OAuth destination</title>', contentType: 'text/html' }); return;
    }
    if (url.pathname === '/auth/v1/token') {
      fixture.grants.push(url.searchParams.get('grant_type') ?? '');
      const body: unknown = route.request().postDataJSON();
      if (url.searchParams.get('grant_type') === 'pkce') {
        if (typeof body !== 'object' || body === null || !('code_verifier' in body) || typeof body.code_verifier !== 'string') throw new Error('Missing real SDK PKCE verifier.');
        fixture.verifiers.push(body.code_verifier);
      } else if (url.searchParams.get('grant_type') !== 'refresh_token') throw new Error('Unexpected SDK grant.');
      if (fixture.rejectExchange) {
        await route.fulfill({ status: 400, json: { error: 'invalid_grant', error_description: 'synthetic-private-error' }, headers }); return;
      }
      const expires = Math.floor(Date.now() / 1000) + 3600;
      const token = [Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url'), Buffer.from(JSON.stringify({ sub: user.id, exp: expires, role: 'authenticated' })).toString('base64url'), Buffer.from('synthetic-signature').toString('base64url')].join('.');
      await route.fulfill({ json: { access_token: token, refresh_token: 'synthetic-refresh', expires_in: 3600, expires_at: expires, token_type: 'bearer',
        provider_token: 'synthetic-provider', provider_refresh_token: 'synthetic-provider-refresh', user }, headers }); return;
    }
    if (url.pathname === '/rest/v1/rpc/revoke_own_sessions') { await route.fulfill({ json: true, headers }); return; }
    if (url.pathname === '/rest/v1/rpc/activate_github_account') {
      expect(route.request().postData()).toBe('{}');
      await route.fulfill({ json: fixture.restricted ? { status: 'suspended' } : fixture.account, headers }); return;
    }
    if (url.pathname === '/auth/v1/logout') { await route.fulfill({ status: 204, headers }); return; }
    if (url.pathname === '/auth/v1/user') { await route.fulfill({ json: user, headers }); return; }
    await route.fallback();
  });
  return fixture;
}

test('GitHub PKCE resumes the task with visible trusted identity and private-safe sign-out', async ({ page, context }) => {
  const fixture = await provider(context);
  await page.goto('/?q=Orbit');
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Continue with GitHub' }).click();
  await expect(page).toHaveURL(new RegExp(`${origin}/auth/v1/authorize`));
  await page.goto('/auth/callback?code=synthetic-code');
  await expect(page).toHaveURL('http://127.0.0.1:4173/?q=Orbit');
  await page.goto('/profile');
  await expect(page.getByText('GitHub ID 900000000000001', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '@fixture-maker-a' })).toHaveAttribute('href', 'https://github.com/fixture-maker-a');
  await expect(page.getByText('Shared fixture name', { exact: true })).toBeVisible();
  expect(fixture.verifiers).toHaveLength(1);
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fixture.verifiers[0]))).toString('base64url');
  expect(fixture.challenges).toEqual([challenge]);
  expect(await page.locator('body').innerText()).not.toContain('synthetic-private');
  expect(await page.evaluate(() => localStorage.getItem('tryit.auth'))).not.toContain('synthetic-provider');
  expect(await page.evaluate(() => localStorage.getItem('tryit.auth'))).not.toContain('synthetic-private');
  expect(await page.evaluate(() => sessionStorage.getItem('tryit.auth-code-verifier'))).toBeNull();
  await page.reload(); await expect(page.getByText('GitHub ID 900000000000001', { exact: true })).toBeVisible();
  fixture.account.profile.githubUsername = 'fixture-renamed';
  await page.evaluate(() => {
    const stored: unknown = JSON.parse(localStorage.getItem('tryit.auth') ?? 'null');
    if (typeof stored !== 'object' || stored === null) throw new Error('Missing stored session.');
    localStorage.setItem('tryit.auth', JSON.stringify({ ...stored, expires_at: 0 }));
  });
  await page.reload(); await expect(page.getByRole('link', { name: '@fixture-renamed' })).toBeVisible();
  expect(fixture.grants).toContain('refresh_token');
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  if (await page.getByRole('button', { name: 'Menu', exact: true }).isVisible()) await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeEnabled();
  await expect(page.getByText('GitHub ID 900000000000001', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('tryit.auth'))).toBeNull();
  await page.goto('/auth/callback?code=synthetic-code');
  await expect(page).toHaveURL('http://127.0.0.1:4173/auth/callback');
  await expect(page.getByRole('alert')).toContainText('canceled, expired or could not be verified');
  expect(fixture.verifiers).toHaveLength(1);
});

test('cancellation and rejected PKCE returns remove parameters and allow a clean retry', async ({ page, context }) => {
  const fixture = await provider(context);
  await page.goto('/sign-in'); await page.getByRole('button', { name: 'Continue with GitHub' }).click();
  await expect(page).toHaveURL(new RegExp(`${origin}/auth/v1/authorize`));
  await page.goto('/auth/callback?error=access_denied&error_description=synthetic-private-error');
  await expect(page.getByRole('alert')).toContainText('Please start again');
  expect(page.url()).toBe('http://127.0.0.1:4173/auth/callback'); expect(fixture.verifiers).toHaveLength(0);
  fixture.rejectExchange = true;
  await page.getByRole('button', { name: 'Continue with GitHub' }).click();
  await expect(page).toHaveURL(new RegExp(`${origin}/auth/v1/authorize`));
  await page.goto('/auth/callback?code=synthetic-expired-code');
  await expect(page.getByRole('alert')).toContainText('Please start again');
  expect(await page.locator('body').innerText()).not.toContain('synthetic-private-error');
  expect(page.url()).toBe('http://127.0.0.1:4173/auth/callback'); expect(fixture.verifiers).toHaveLength(1);
});

test('two tabs keep independent PKCE verifiers and use the same trusted profile', async ({ page, context }) => {
  const fixture = await provider(context);
  const second = await context.newPage();
  for (const tab of [page, second]) {
    await tab.goto('/sign-in'); await tab.getByRole('button', { name: 'Continue with GitHub' }).click();
    await expect(tab).toHaveURL(new RegExp(`${origin}/auth/v1/authorize`));
  }
  for (const tab of [page, second]) {
    await tab.goto('/auth/callback?code=synthetic-code');
    await expect(tab.getByRole('link', { name: 'Profile', exact: true })).toBeVisible();
    await tab.goto('/profile');
    await expect(tab.getByText('GitHub ID 900000000000001', { exact: true })).toBeVisible();
  }
  expect(new Set(fixture.verifiers).size).toBe(2); expect(new Set(fixture.challenges).size).toBe(2);
  fixture.restricted = true;
  await page.reload(); await expect(page.getByRole('region', { name: 'Your account' }).getByRole('status')).toContainText('suspended');
  await expect(page.getByText('GitHub ID 900000000000001', { exact: true })).toHaveCount(0);
  await second.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeEnabled();
});

test('direct sign-in route survives reload and resumes only a safe original task', async ({ page, context }) => {
  await provider(context);
  await page.goto('/sign-in?next=%2F%3Fq%3DOrbit');
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page).toHaveTitle('Sign in · Tryit');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  const button = page.getByRole('button', { name: 'Continue with GitHub', exact: true });
  await expect(button).toHaveCount(1);
  await button.focus(); await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`${origin}/auth/v1/authorize`));
  await page.goto('/auth/callback?code=synthetic-code');
  await expect(page).toHaveURL('http://127.0.0.1:4173/?q=Orbit');
  await page.goto('/profile');
  await expect(page.getByText('GitHub ID 900000000000001', { exact: true })).toBeVisible();
});

test('sign-in route rejects an external task return', async ({ page, context }) => {
  await provider(context);
  await page.goto('/sign-in?next=%2F%2Fevil.invalid');
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Continue with GitHub', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${origin}/auth/v1/authorize`));
  await page.goto('/auth/callback?code=synthetic-code');
  await expect(page).toHaveURL('http://127.0.0.1:4173/');
});
