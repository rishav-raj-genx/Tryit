import { test as base } from '@playwright/test';
export { expect, type BrowserContext, type Page, type Route } from '@playwright/test';
export const test = base.extend<{
  readonly localData: undefined;
}>({ localData: [async ({ context }, use) => {
      await context.route('https://abcdefghijklmnopqrst.supabase.co/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
        if (route.request().method() === 'OPTIONS') {
          await route.fulfill({ status: 204, headers });
          return;
        }
        if (path.endsWith('/get_inbox_unread')) { await route.fulfill({json:{unread:0,asOf:'2026-12-15T00:00:00Z'},headers});return; }
        if (path.endsWith('/list_project_comments')) { await route.fulfill({ json: null, headers }); return; }
        if (path.endsWith('/get_project_engagement')) { await route.fulfill({ json: null, headers }); return; }
        if (path.endsWith('/list_public_projects')) {
          await route.fulfill({ json: { projects: [], snapshot: null, nextCursor: null }, headers });
          return;
        }
        throw new Error('Unhandled local fixture API request.');
      });
      await use(undefined);
    }, { auto: true }] });
