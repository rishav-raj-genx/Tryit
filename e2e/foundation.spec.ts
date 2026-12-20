import { expect, test } from './fixtures';
import AxeBuilder from '@axe-core/playwright';

test('keyboard, responsive empty/search state and working routes', async ({ page, browserName }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'No projects yet' })).toBeVisible();
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('main')).toBeFocused();
    const input = page.getByRole('searchbox', { name: 'Project name' });
    await input.fill('Orbit'); await input.press('Enter');
    await expect(page.getByRole('heading', { name: 'No matching projects' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.getByRole('heading', { name: 'No projects yet' })).toBeVisible();
    await expect(input).toBeFocused();
    await page.goBack(); await expect(input).toHaveValue('Orbit');
    if (width <= 600) await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('navigation', { name: 'More navigation' }).getByRole('link', { name: 'Help', exact: true }).click();
    await expect(page.getByRole('main')).toBeFocused();
    await page.reload(); await expect(page).toHaveTitle('Help · Tryit');
    await page.goto('/not-a-page');
    await page.getByRole('link', { name: 'Back to projects' }).click();
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
  expect(errors).toEqual([]);
});

test('built deep links, CSP and distinct HTML/asset caching', async ({ page }) => {
  for (const path of ['/', '/about', '/auth/callback', '/settings', '/admin/reports']) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    expect(response?.headers()['cache-control']).toBe('no-cache');
    expect(response?.headers()['x-content-type-options']).toBe('nosniff');
    expect(response?.headers()['referrer-policy']).toBe('no-referrer');
    expect(response?.headers()['content-security-policy']).toContain("form-action 'self' https://github.com");
    await expect(page.getByRole('main')).toBeVisible();
    await page.reload(); await expect(page.getByRole('main')).toBeVisible();
  }
  const asset = await page.locator('script[src]').getAttribute('src');
  if (!asset) throw new Error('Built script asset missing.');
  const response = await page.request.get(asset);
  expect(response.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
  expect((await page.request.get('/assets/missing.js')).status()).toBe(404);
});

test('CSP permits configured Auth requests and GitHub consent, blocks injection and untrusted requests', async ({ page }) => {
  const allowed = 'https://abcdefghijklmnopqrst.supabase.co';
  await page.route(`${allowed}/**`, (route) => route.fulfill({ status: 200, body: '{}', contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' } }));
  let blockedReached = false;
  await page.route('https://blocked.example/**', async (route) => { blockedReached = true; await route.fulfill({ status: 200, body: '{}', contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' } }); });
  let githubReached = false;
  await page.route('https://github.com/**', async (route) => { githubReached = true; await route.fulfill({ status: 200, body: '<title>Synthetic consent destination</title>', contentType: 'text/html' }); });
  await page.goto('/');
  expect(await page.evaluate(async (origin: string) => (await fetch(`${origin}/auth/v1/authorize`)).status, allowed)).toBe(200);
  const blocked = await page.evaluate(async () => {
    try { await fetch('https://blocked.example/auth'); return false; }
    catch { return true; }
  });
  expect(blocked).toBe(true);
  expect(blockedReached).toBe(false);
  await page.evaluate(() => { const script = document.createElement('script'); script.textContent = 'document.documentElement.dataset.injected = "yes"'; document.head.append(script); });
  expect(await page.locator('html').getAttribute('data-injected')).toBeNull();
  await page.evaluate(() => { const form = document.createElement('form'); form.action = 'https://github.com/login/oauth/authorize'; form.method = 'get'; const button = document.createElement('button'); button.textContent = 'Synthetic consent'; form.append(button); document.body.append(form); });
  await page.getByRole('button', { name: 'Synthetic consent' }).click();
  await expect(page).toHaveURL(/github\.com\/login\/oauth\/authorize/);
  expect(githubReached).toBe(true);
  const deniedPage = await page.context().newPage();
  let deniedFormReached = false;
  await deniedPage.route('https://blocked.example/**', async (route) => { deniedFormReached = true; await route.fulfill({ status: 200, body: 'Untrusted destination reached' }); });
  await deniedPage.goto('/');
  await deniedPage.evaluate(() => {
    const form = document.createElement('form'); form.action = 'https://blocked.example/consent';
    const button = document.createElement('button'); button.textContent = 'Untrusted consent'; form.append(button); document.body.append(form);
  });
  const violation = deniedPage.waitForEvent('console', { predicate: (message) => message.type() === 'error' && message.text().includes('form-action') });
  // CSP denies this navigation; wait for its refusal rather than a page commit.
  await deniedPage.getByRole('button', { name: 'Untrusted consent' }).focus();
  await deniedPage.keyboard.press('Enter');
  await violation;
  expect(deniedFormReached).toBe(false);
  await deniedPage.close();
});

test('production render failure has a private-safe keyboard recovery', async ({ page }) => {
  let injected = false;
  let shouldInject = true;
  await page.route('**/assets/*.js', async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    if (!shouldInject) { await route.fulfill({ response }); return; }
    const needle = '`No projects yet`';
    if (source.split(needle).length !== 2) throw new Error('Boundary fixture did not identify exactly one real render expression.');
    injected = true;
    await route.fulfill({ response, body: source.replace(needle, '(() => { throw new Error("synthetic-boundary-private-detail"); })()') });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'This page couldn’t load.' })).toBeVisible();
  expect(injected).toBe(true);
  await expect(page.getByRole('main')).not.toContainText('synthetic-boundary-private-detail');
  await expect(page.getByRole('link', { name: 'Back to projects' })).toHaveAttribute('href', '/');
  shouldInject = false;
  await page.getByRole('button', { name: 'Reload page' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'No projects yet' })).toBeVisible();
});
