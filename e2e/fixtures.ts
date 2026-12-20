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
        if (path.endsWith('/get_operating_status')) { await route.fulfill({json:{participationPaused:false,message:'',revision:0,changedAt:'2026-12-16T00:00:00Z'},headers});return; }
        if (path.endsWith('/get_inbox_unread')) { await route.fulfill({json:{unread:0,asOf:'2026-12-15T00:00:00Z'},headers});return; }
        if (path.endsWith('/get_maker_recognition')) {
          const body: unknown = route.request().postDataJSON();
          if (typeof body !== 'object' || body === null || !('input' in body) || typeof body.input !== 'object' || body.input === null || !('githubId' in body.input)) throw new Error('Missing recognition fixture identity');
          const progress = { days: 0, green: { minimumDays: 60, requiredProjects: 3, votesEach: 15, feedbackEach: 3, requiredSupporters: 40, requiredMonths: 2, projects: 0, supporters: 0, months: 0 }, gold: { minimumDays: 180, requiredProjects: 5, votesEach: 40, feedbackEach: 8, requiredSupporters: 150, requiredMonths: 4, projects: 0, supporters: 0, months: 0 } };
          await route.fulfill({ json: { githubId: body.input.githubId, asOf: '2026-12-15T00:00:00Z', tier: 'purple', progress: route.request().headers()['authorization'] ? progress : null, page: 0, nextPage: null, totalAwards: 0, awards: [] }, headers }); return;
        }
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
