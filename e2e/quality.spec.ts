import { mkdirSync, writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures';
import { project, setupProjects, origin } from './projects-fixture';
import type { ProjectBoard } from '../src/features/rankings/contracts';

interface ShiftTrace { readonly value: number; readonly at: number; readonly nodes: readonly string[] }
interface LabVitals { lcp: number | null; cls: number | null; interaction: number | null }
interface LabSample { readonly run: number; readonly phase: 'cold' | 'warm-spa'; readonly feedMs: number; readonly detailMs: number; readonly voteMs: number; readonly rankingMs: number; readonly firstScreenBytes: number; readonly vitals: LabVitals; readonly shifts: readonly ShiftTrace[] }
declare global { interface Window { tryitQualityVitals?: LabVitals; tryitQualityShifts?: ShiftTrace[] } }
const evidence = '/tmp/tryit-8e-repair-evidence/quality';
const id = project(1).projectId;

function board(): ProjectBoard {
 const projects = Array.from({ length: 20 }, (_, n) => ({ rank: n + 1, votes: 20 - n, projectId: project(n + 1).projectId, title: project(n + 1).title, tagline: 'Synthetic lab project', firstPublishedAt: '2026-12-15T01:00:00Z', makerGithubId: '900000000000001', makerGithubUsername: 'fixture-maker', makerDisplayName: 'Fixture maker' }));
 return { scoringVersion: 1, timeZone: 'Asia/Kolkata', asOf: '2026-12-15T12:00:00Z', period: { kind: 'week', offset: 0, startsAt: '2026-12-13T18:30:00Z', endsAt: '2026-12-20T18:30:00Z', closed: false, previous: 1, next: null }, page: 0, nextPage: null, total: 20, winner: projects[0] ?? null, award: null, projects };
}

for (const width of [320, 390, 768, 1440]) test(`quality reflow, enlarged text, reduced motion and honest labels at ${String(width)}`, async ({ page, context }) => {
 const fixture = await setupProjects(context);
 fixture.rows.set(id, project(1));
 fixture.metadata.set(id, { status: 'unavailable', snapshot: null, checkedAt: null, nextRefreshAt: null, refreshAllowed: false, refreshPending: false });
 await page.emulateMedia({ reducedMotion: 'reduce' });
 await page.setViewportSize({ width, height: 900 });
 await page.goto('/p/' + id);
 await expect(page.getByRole('heading', { name: project(1).title, exact: true })).toBeVisible();
 await expect(page.getByText('A click proves neither an external visit nor a signup.', { exact: false })).toBeVisible();
 await expect(page.getByRole('button', { name: /automatically.*star|star.*automatically/i })).toHaveCount(0);
 await expect(page.getByText('Repository metadata is unavailable. No star count is assumed.', { exact: true })).toBeVisible();
 expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
 await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
 expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
 const heading = page.getByRole('heading', { name: 'Community evidence', exact: true });
 expect(await heading.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
 await page.goto('/sign-in');
 await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByText('You are signed in with GitHub.', { exact: true })).toBeVisible();
 await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
 expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
 expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
 mkdirSync(evidence, { recursive: true, mode: 0o700 });
 await page.screenshot({ path: `${evidence}/sign-in-${test.info().project.name}-${String(width)}.png`, fullPage: true });
});

test('cold navigation and warm SPA lab timings use five independent synthetic contexts', async ({ browser, browserName }) => {
 const samples: LabSample[] = [];
 for (let run = 1; run <= 5; run += 1) {
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:4173', viewport: { width: 390, height: 900 }, reducedMotion: 'reduce' });
  try {
   const fixture = await setupProjects(context, true, true);
   for (let n = 1; n <= 20; n += 1) { const row = project(n); fixture.rows.set(row.projectId, row); }
   await context.route(origin + '/rest/v1/rpc/get_project_rankings', route => route.fulfill({ json: board(), headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' } }));
   await context.addInitScript(() => {
    const vitals: LabVitals = { lcp: null, cls: PerformanceObserver.supportedEntryTypes.includes('layout-shift') ? 0 : null, interaction: null }; window.tryitQualityVitals = vitals; window.tryitQualityShifts = [];
    const observe = (type: string, callback: (entry: PerformanceEntry) => void): void => {
     if (PerformanceObserver.supportedEntryTypes.includes(type)) new PerformanceObserver(list => { for (const entry of list.getEntries()) callback(entry); }).observe({ type, buffered: true });
    };
    observe('largest-contentful-paint', entry => { vitals.lcp = entry.startTime; });
    observe('layout-shift', entry => {
     if ('value' in entry && typeof entry.value === 'number' && 'hadRecentInput' in entry && !entry.hadRecentInput) {
      vitals.cls = (vitals.cls ?? 0) + entry.value;
      const sources: unknown = 'sources' in entry ? entry.sources : [];
      const nodes = Array.isArray(sources) ? sources.map((source: unknown): string => {
       if (typeof source !== 'object' || source === null || !('node' in source) || !(source.node instanceof Element)) return 'unknown';
       const before = 'previousRect' in source && source.previousRect instanceof DOMRectReadOnly ? source.previousRect.y : null;
       const after = 'currentRect' in source && source.currentRect instanceof DOMRectReadOnly ? source.currentRect.y : null;
       return source.node.tagName.toLowerCase() + '.' + [...source.node.classList].join('.') + ': ' + String(before) + ' -> ' + String(after);
      }) : [];
      window.tryitQualityShifts?.push({ value: entry.value, at: entry.startTime, nodes });
     }
    });
    observe('event', entry => { if ('interactionId' in entry && typeof entry.interactionId === 'number' && entry.interactionId > 0) vitals.interaction = Math.max(vitals.interaction ?? 0, entry.duration); });
   });
   const page = await context.newPage();
   let receivedBytes = 0;
   let measuringFeed = false;
   const transfers: Promise<void>[] = [];
   page.on('requestfinished', request => { if (measuringFeed) transfers.push(request.sizes().then(size => { if (size.responseBodySize < 0) throw new Error('Browser did not report response byte size.'); receivedBytes += size.responseBodySize; })); });
   for (const phase of ['cold', 'warm-spa'] as const) {
    const bytesBefore = receivedBytes;
    measuringFeed = true;
    const started = performance.now();
    if (phase === 'cold') await page.goto('/'); else await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Projects', exact: true }).click();
    await expect(page.getByRole('link', { name: project(20).title, exact: true })).toBeVisible();
    const feedMs = performance.now() - started;
    await page.evaluate(() => new Promise<void>(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => { resolve(); }); }); }));
    await Promise.all(transfers);
    measuringFeed = false;
    const firstScreenBytes = receivedBytes - bytesBefore;
    const detailStart = performance.now();
    await page.getByRole('link', { name: project(20).title, exact: true }).click();
    await expect(page.getByRole('heading', { name: project(20).title, exact: true })).toBeVisible();
    const vote = page.getByRole('button', { name: phase === 'cold' ? 'Upvote' : 'Undo upvote', exact: true });
    await expect(vote).toBeEnabled();
    const detailMs = performance.now() - detailStart;
    const voteStart = performance.now(); await vote.click();
    await expect(page.getByRole('button', { name: phase === 'cold' ? 'Undo upvote' : 'Upvote', exact: true })).toHaveAttribute('aria-pressed', phase === 'cold' ? 'true' : 'false');
    const voteMs = performance.now() - voteStart;
    const rankStart = performance.now(); await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Rankings', exact: true }).click();
    await expect(page.getByRole('link', { name: project(20).title, exact: true })).toBeVisible();
    const rankingMs = performance.now() - rankStart;
    await page.evaluate(() => new Promise<void>(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => { resolve(); }); }); }));
    const vitals = await page.evaluate(() => window.tryitQualityVitals ?? { lcp: null, cls: null, interaction: null });
    const shifts = await page.evaluate(() => window.tryitQualityShifts ?? []);
    samples.push({ run, phase, feedMs, detailMs, voteMs, rankingMs, firstScreenBytes, vitals, shifts });
    mkdirSync(evidence, { recursive: true, mode: 0o700 });
    writeFileSync(`${evidence}/lab-partial-${browserName}.json`, JSON.stringify(samples, null, 2) + '\n');
    if (browserName === 'chromium') { expect(vitals.cls).not.toBeNull(); expect(vitals.cls).toBeLessThanOrEqual(0.1); }
   }
  } finally { await context.close(); }
 }
 mkdirSync(evidence, { recursive: true, mode: 0o700 });
 writeFileSync(`${evidence}/lab-${browserName}.json`, JSON.stringify({ browserName, viewport: '390x900 desktop emulation', network: 'unthrottled loopback; synthetic API interception; routing disables HTTP cache; warm means loaded SPA modules', dataset: '20 synthetic projects, no screenshots', transfer: 'browser-reported completed response body bytes including synthetic API; local server does not compress; see separate gzip/Brotli asset report', fieldVitals: 'UNKNOWN; event duration is not field INP', samples }, null, 2) + '\n');
 expect(samples).toHaveLength(10);
});
