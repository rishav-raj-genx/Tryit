import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixtures';
import { setupProjects } from './projects-fixture';

test('compact mobile navigation expands route links and closes accessibly', async ({ page, context, browserName }) => {
  await setupProjects(context);
  for (const width of [320, 390, 600, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    const mainNav = page.getByRole('navigation', { name: 'Main navigation' });
    if (browserName === 'chromium' && (width === 390 || width === 1440)) await page.screenshot({ path: `/tmp/tryit-navbar-${String(width)}.png` });
    await expect(mainNav.getByRole('link', { name: 'Projects', exact: true })).toBeVisible();
    await expect(mainNav.getByRole('link', { name: 'Rankings', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Publish', exact: true })).toBeVisible();
    if (width <= 600) {
      await expect(page.getByRole('region', { name: 'Your account' })).toBeHidden();
      const bounds = await page.locator('.site-header').boundingBox();
      expect(bounds?.height).toBeLessThan(135);
      await menu.click();
      await expect(page.getByRole('button', { name: 'Close menu', exact: true })).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('navigation', { name: 'More navigation' }).getByRole('link', { name: 'Profile', exact: true })).toBeVisible();
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(menu).toBeFocused();
      await expect(page.getByRole('region', { name: 'Your account' })).toBeHidden();
      await menu.click();
      await page.getByRole('navigation', { name: 'More navigation' }).getByRole('link', { name: 'Help', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Help', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Menu', exact: true })).toHaveAttribute('aria-expanded', 'false');
    } else {
      await expect(menu).toBeHidden();
      await expect(page.getByRole('navigation', { name: 'More navigation' }).getByRole('link', { name: 'Profile', exact: true })).toBeVisible();
    }
    await expect(page.locator('.site-header .account-identity')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'About', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});


test('identity and sign-out live on the personal profile; old About links resolve to Help', async ({ page, context }) => {
  await setupProjects(context);
  await page.goto('/');
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await expect(page).toHaveURL('/profile');
  await expect(page.getByRole('heading', { name: 'Your profile', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Your account' })).toContainText('GitHub ID');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Profile actions' }).getByRole('link', { name: /Public profile/ })).toHaveAttribute('href', '/u/900000000000001');
  await page.setViewportSize({ width: 320, height: 900 });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const path of ['/', '/submit', '/help']) {
    await page.goto(path);
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
    await expect(page.locator('.site-header .account-identity')).toHaveCount(0);
  }
  await page.goto('/about');
  await expect(page).toHaveURL('/help');
  await expect(page.getByRole('heading', { name: 'About Tryit', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Account recovery and support', exact: true })).toBeVisible();
});
