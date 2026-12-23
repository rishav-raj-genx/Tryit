import { imageFixture } from '../scripts/media-fixtures';
import { inspectImage } from '../supabase/functions/_shared/image-input';
import { processImage } from '../supabase/functions/_shared/image-codec';
import { test, expect, type Page } from './fixtures';
import { project, setupProjects } from './projects-fixture';
import AxeBuilder from '@axe-core/playwright';
async function fillProject(page: Page, title = 'Local draft'): Promise<void> {
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Tagline', { exact: true }).fill('A useful synthetic demo');
  await page.getByLabel('Description', { exact: true }).fill('Plain text <script>window.fixtureXss=true</script>');
  await page.getByLabel('Tech tags', { exact: true }).fill('TS, css');
  await page.getByLabel('Live HTTPS URL', { exact: true }).fill('https://demo.example.com/local');
  await page.getByLabel('GitHub repository URL', { exact: true }).fill('https://github.com/fixture/local');
}
async function save(page: Page): Promise<void> { await page.getByRole('button', { name: 'Save draft', exact: true }).click(); await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible(); }
test('private draft, inline validation, shared preview, lost response recovery and fixture publication', async ({ page, context }) => {
  const fixture = await setupProjects(context);
  await page.goto('/submit');
  await page.getByRole('link', { name: 'New project', exact: true }).click();
  expect(fixture.rows.size).toBe(0);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  expect(fixture.rows.size).toBe(0);
  await fillProject(page);
  await page.getByRole('link', { name: '← Saved projects', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Local draft');
  fixture.lostReply = true;
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Retry last request' })).toBeVisible();
  expect(fixture.rows.size).toBe(1);
  await page.getByRole('button', { name: 'Retry last request' }).click();
  await expect(page.getByText('Draft saved.', { exact: true })).toBeVisible();
  expect(fixture.rows.size).toBe(1);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Private preview' }).getByRole('heading', { name: 'Local draft' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Private preview' }).getByText('Plain text <script>window.fixtureXss=true</script>', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => 'fixtureXss' in window)).toBe(false);
  await page.getByRole('button', { name: 'Publish project', exact: true }).click();
  await expect(page.getByText('Confirm that you have the right to share this work.', { exact: true })).toBeVisible();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Publish project', exact: true }).click();
  await expect(page.getByText(/Repository verification is unavailable/)).toBeVisible();
  expect([...fixture.rows.values()][0]?.state).toBe('draft');
  fixture.verifier = true;
  await page.getByRole('button', { name: 'Publish project', exact: true }).click();
  await expect(page).toHaveURL(/\/p\/[a-f0-9-]+$/);
  await expect(page.getByRole('heading', { name: 'Local draft', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Try live/ })).toHaveAttribute('href', 'https://demo.example.com/local');
  await page.getByRole('link', { name: 'Edit project', exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill('Unsaved after return');
  await page.getByRole('link', { name: '← Saved projects', exact: true }).click();
  await page.getByRole('button', { name: 'Leave without saving', exact: true }).click();
  await page.getByRole('link', { name: 'Local draft', exact: true }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Local draft');
});
test('recent keyset pages, server filters, detail back scroll, focus and hidden refresh', async ({ page, context }) => {
  await page.addInitScript(() => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
      const loading = Array.from(document.querySelectorAll('[role="status"]')).some(node => node.textContent === 'Loading projects…');
      if (loading) { callback(performance.now()); return 0; }
      return frame(callback);
    };
    document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.earlyFrameInstalled = 'true'; }, { once: true });
  });
  const fixture = await setupProjects(context, false);
  for (let n = 1; n <= 23; n += 1) {
    const row = project(n);
    fixture.rows.set(row.projectId, row);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?q=Project&tag=ts');
  await expect(page.locator('html')).toHaveAttribute('data-early-frame-installed', 'true');
  await expect(page.locator('.project-card')).toHaveCount(10);
  await expect(page.locator('.project-card h3').first()).toHaveText('Project 23');
  await page.getByRole('button', { name: 'Load more projects', exact: true }).click();
  await expect(page.locator('.project-card')).toHaveCount(20);
  const latest = { ...project(24), firstPublishedAt: '2026-12-15T04:00:00.123456Z' };
  fixture.rows.set(latest.projectId, latest);
  const title = page.getByRole('link', { name: 'Project 08', exact: true });
  await title.scrollIntoViewIfNeeded();
  const scroll = await page.evaluate(() => window.scrollY);
  await title.click();
  await expect(page.getByRole('heading', { name: 'Project 08', exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'View on GitHub', exact: true })).toHaveAttribute('rel', 'noopener noreferrer');
  await page.getByRole('link', { name: '← Back to projects' }).click();
  await expect(page).toHaveURL('/?q=Project&tag=ts');
  await expect(page.locator('.project-card')).toHaveCount(20);
  await expect(page.getByRole('link', { name: 'Project 24', exact: true })).toHaveCount(0);
  await expect(title).toBeFocused();
  await expect.poll(async () => Math.abs(await page.evaluate(() => window.scrollY) - scroll)).toBeLessThan(5);
  expect(fixture.searches.some(input => input.q === 'Project' && input.tag === 'ts' && input.cursor !== null && input.snapshot !== null)).toBe(true);
  const row = fixture.rows.get(project(8).projectId);
  if (!row)
    throw new Error('Missing fixture.');
  fixture.rows.set(row.projectId, { ...row, visibility: 'hidden' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(title).toHaveCount(0);
  await page.goto(`/p/${row.projectId}`);
  await expect(page.getByRole('heading', { name: 'Project unavailable', exact: true })).toBeVisible();
  await page.goto('/');
  await page.getByLabel('Project name', { exact: true }).fill('Project 03');
  await page.getByLabel('Tech tag', { exact: true }).fill('ts');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.locator('.project-card')).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Project 03', exact: true })).toBeVisible();
});
test('upload progress, failed retry, checked image preview and removal', async ({ page, context }) => {
  const fixture = await setupProjects(context);
  await page.goto('/submit?new=1');
  await fillProject(page);
  await save(page);
  await page.getByLabel('Screenshot file', { exact: true }).setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: Buffer.from(imageFixture('png').bytes) });
  await page.getByLabel('Screenshot alt text', { exact: true }).fill('Synthetic first screenshot');
  let release: () => void = () => { throw new Error('Upload wait not initialized.'); };
  fixture.uploadWait = new Promise<void>(resolve => { release = resolve; });
  fixture.uploadFailure = true;
  await page.getByRole('button', { name: 'Upload screenshot', exact: true }).click();
  await expect(page.getByRole('progressbar', { name: 'Screenshot upload' })).toBeVisible();
  release();
  await expect(page.getByRole('button', { name: 'Retry screenshot', exact: true })).toBeVisible();
  fixture.uploadWait = null;
  await page.getByRole('button', { name: 'Retry screenshot', exact: true }).click();
  await expect(page.getByText('Screenshot saved.', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Synthetic first screenshot', exact: true })).toBeVisible();
  expect(fixture.uploadCalls).toBe(2);
  await page.getByRole('button', { name: 'Remove screenshot', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Synthetic first screenshot', exact: true })).toHaveCount(0);
});
test('stale owner edit keeps fields while a hide rejects writes; withdrawal clears public surfaces', async ({ page, context }) => {
  const fixture = await setupProjects(context);
  const row = project(1);
  fixture.rows.set(row.projectId, row);
  await page.goto(`/p/${row.projectId}/edit`);
  await page.getByLabel('Title', { exact: true }).fill('My competing edit');
  fixture.rows.set(row.projectId, { ...row, revision: 2, title: 'Saved elsewhere' });
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText(/A newer saved version exists/)).toBeVisible();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('My competing edit');
  await page.getByRole('button', { name: 'Check saved version', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Saved version · revision 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep my fields with current revision' }).click();
  fixture.rows.set(row.projectId, { ...row, revision: 3, visibility: 'hidden' });
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText(/This action is unavailable/)).toBeVisible();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('My competing edit');
  await page.getByRole('link', { name: '← Saved projects', exact: true }).click();
  await page.getByRole('button', { name: 'Leave without saving' }).click();
  fixture.rows.set(row.projectId, { ...row, revision: 4 });
  await page.goto(`/p/${row.projectId}/edit`);
  await page.getByRole('button', { name: 'Withdraw listing', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm withdrawal', exact: true }).click();
  await expect(page).toHaveURL('/submit');
  expect(fixture.rows.get(row.projectId)?.state).toBe('withdrawn');
  await page.goto('/');
  await expect(page.locator('.project-card')).toHaveCount(0);
  await page.goto(`/p/${row.projectId}`);
  await expect(page.getByRole('heading', { name: 'Project unavailable' })).toBeVisible();
});
test('mobile and wide publication and detail remain accessible; blocked accounts have no editor', async ({ page, context }) => {
  const fixture = await setupProjects(context);
  const row = project(1);
  fixture.rows.set(row.projectId, row);
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/submit?new=1');
    await expect(page.getByLabel('Title', { exact: true })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.goto(`/p/${row.projectId}`);
    await expect(page.getByRole('heading', { name: row.title, exact: true })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  fixture.status = 'suspended';
  await page.goto('/submit?new=1');
  await expect(page.getByRole('heading', { name: 'Publishing unavailable' })).toBeVisible();
  await expect(page.getByLabel('Title', { exact: true })).toHaveCount(0);
  fixture.status = 'pending';
  await page.goto('/submit?new=1');
  await expect(page.getByRole('heading', { name: 'Publishing unavailable' })).toBeVisible();
  await expect(page.getByLabel('Title', { exact: true })).toHaveCount(0);
});

test('demo return preserves filters and position; ordered images and explicit refresh work',async({page,context})=>{
 const fixture=await setupProjects(context,false);for(let n=1;n<=12;n+=1){const row=project(n);fixture.rows.set(row.projectId,row);}
 const row=project(3);fixture.images.set(row.projectId,[3,1,2].map(n=>({imageId:`40000000-0000-4000-8000-${String(n).padStart(12,'0')}`,requestId:`50000000-0000-4000-8000-${String(n).padStart(12,'0')}`,position:n,alt:`Screen ${String(n)}`,status:'ready'})));
 await context.route('https://demo.example.com/**',async route=>{await route.fulfill({contentType:'text/html',body:'<title>Synthetic demo</title><h1>Demo fixture</h1>'});});
 await page.setViewportSize({width:390,height:844});await page.goto('/?q=Project&tag=ts');await expect(page.locator('.project-card')).toHaveCount(10);
 const card=page.locator('.project-card').filter({has:page.getByRole('link',{name:'Project 03',exact:true})});const action=card.getByRole('link',{name:/Try live/});await action.scrollIntoViewIfNeeded();await action.evaluate(element=>{element.addEventListener('click',()=>{document.documentElement.dataset.demoActivationScroll=String(window.scrollY);},{once:true});});const popup=page.waitForEvent('popup');await action.click();const y=Number(await page.locator('html').getAttribute('data-demo-activation-scroll'));expect(Number.isFinite(y)).toBe(true);expect(y).toBeGreaterThan(0);const demo=await popup;await expect(demo.getByRole('heading',{name:'Demo fixture'})).toBeVisible();await demo.close();await page.bringToFront();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.locator('.project-card')).toHaveCount(10);await expect(page).toHaveURL('/?q=Project&tag=ts');await expect.poll(async()=>Math.abs(await page.evaluate(()=>window.scrollY)-y)).toBeLessThan(5);
 await page.getByRole('link',{name:'Project 03',exact:true}).click();await expect(page.locator('.project-gallery li')).toHaveCount(3);for(const item of await page.locator('.project-gallery li').all()){await item.scrollIntoViewIfNeeded();await expect(item.getByRole('img')).toBeVisible();}await expect(page.locator('.project-gallery img')).toHaveCount(3);await expect(page.locator('.project-gallery img').first()).toHaveAttribute('loading','lazy');expect(await page.locator('.project-gallery img').evaluateAll(images=>images.map(image=>image.getAttribute('alt')))).toEqual(['Screen 1','Screen 2','Screen 3']);await page.getByRole('link',{name:'← Back to projects'}).click();
 const latest={...project(13),firstPublishedAt:'2026-12-15T04:00:00.123456Z'};fixture.rows.set(latest.projectId,latest);await page.getByRole('button',{name:'Refresh recent projects',exact:true}).click();await expect(page.locator('.project-card h3').first()).toHaveText('Project 13');await expect(page.getByRole('button',{name:/vote|feedback|Top/i})).toHaveCount(0);
});

test('browser reload and profile navigation protect unsaved fields; delete requires explicit confirmation',async({page,context})=>{
 const fixture=await setupProjects(context);await page.goto('/submit?new=1');await fillProject(page);const prompt=page.waitForEvent('dialog');const reload=page.evaluate(()=>{window.location.reload();}).then(()=>null,(error:unknown)=>error);const dialog=await prompt;expect(dialog.type()).toBe('beforeunload');await dialog.dismiss();expect(await reload).toBeNull();await expect(page.getByLabel('Title',{exact:true})).toHaveValue('Local draft');
 await page.getByRole('link',{name:'Profile',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();await page.getByRole('button',{name:'Keep editing',exact:true}).click();await expect(page.getByLabel('Title',{exact:true})).toHaveValue('Local draft');
 await save(page);await page.getByRole('button',{name:'Delete project',exact:true}).click();await expect(page.getByRole('button',{name:'Confirm deletion',exact:true})).toBeDisabled();await page.getByLabel('Type DELETE',{exact:true}).fill('DELETE');await page.getByRole('button',{name:'Confirm deletion',exact:true}).click();await expect(page).toHaveURL('/submit');expect([...fixture.rows.values()][0]?.state).toBe('deleted');await expect(page.getByRole('link',{name:'Local draft',exact:true})).toHaveCount(0);
});


test('retina screenshot is resized within server limits and can be published', async ({ page, context }) => {
  const fixture = await setupProjects(context);
  fixture.verifier = true;
  await page.addInitScript(() => {
    const original: unknown = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'send')?.value;
    if (typeof original !== 'function') throw new Error('Upload observer unavailable.');
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null): void {
      if (body instanceof FormData) {
        const image = body.get('image');
        if (image instanceof File) Object.defineProperty(window, 'fixtureScreenshot', { configurable: true, value: image.arrayBuffer().then(bytes => ({ bytes: Array.from(new Uint8Array(bytes)), type: image.type })) });
      }
      Reflect.apply(original, this, [body]);
    };
  });
  await page.goto('/submit?new=1');
  await fillProject(page);
  await save(page);
  await page.getByLabel('Screenshot file', { exact: true }).setInputFiles({ name: 'retina.png', mimeType: 'image/png', buffer: Buffer.from(imageFixture('png', 2940, 1912).bytes) });
  await page.getByLabel('Screenshot alt text', { exact: true }).fill('Synthetic project screenshot');
  await page.getByRole('button', { name: 'Upload screenshot', exact: true }).click();
  await expect(page.getByText('Screenshot saved.', { exact: true })).toBeVisible();
  const uploaded = await page.evaluate(async (): Promise<{ readonly bytes: readonly number[]; readonly type: string }> => {
    const value: unknown = Reflect.get(window, 'fixtureScreenshot');
    if (!(value instanceof Promise)) throw new Error('Upload not observed.');
    return await value as { readonly bytes: readonly number[]; readonly type: string };
  });
  const bytes = new Uint8Array(uploaded.bytes);
  const checked = inspectImage(bytes, uploaded.type);
  expect(checked.width).toBe(1920);
  expect(checked.width * checked.height).toBeLessThanOrEqual(4_000_000);
  expect(bytes.length).toBeLessThanOrEqual(2_000_000);
  expect(processImage(bytes, uploaded.type).display.bytes.length).toBeLessThanOrEqual(180_000);
  await page.getByRole('checkbox', { name: 'I confirm I have the right to share this work.' }).check();
  await page.getByRole('button', { name: 'Publish project', exact: true }).click();
  await expect(page).toHaveURL(/\/p\/[0-9a-f-]+$/);
  expect([...fixture.rows.values()][0]?.state).toBe('published');
});

test('invalid screenshot is explained before upload and does not discard the draft', async ({ page, context }) => {
  const fixture = await setupProjects(context);
  await page.goto('/submit?new=1');
  await fillProject(page);
  await save(page);
  await page.getByLabel('Screenshot file', { exact: true }).setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('invalid bytes') });
  await page.getByLabel('Screenshot alt text', { exact: true }).fill('Synthetic invalid screenshot');
  await page.getByRole('button', { name: 'Upload screenshot', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Choose a valid, nonanimated JPEG, PNG or WebP up to 2 MB and 16 megapixels.');
  expect(fixture.uploadCalls).toBe(0);
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Local draft');
  await page.getByRole('button', { name: 'Clear selected screenshot', exact: true }).click();
  await page.getByRole('checkbox', { name: 'I confirm I have the right to share this work.' }).check();
  await expect(page.getByRole('button', { name: 'Publish project', exact: true })).toBeEnabled();
});

test('publish focuses missing fields and saves new or edited drafts before verification', async ({page, context}) => {
  const fixture = await setupProjects(context);
  await page.goto('/submit?new=1');
  const publish = page.getByRole('button', {name:'Publish project', exact:true});
  await publish.click();
  await expect(page.getByLabel('Title', {exact:true})).toBeFocused();
  expect(fixture.rows.size).toBe(0);
  await fillProject(page);
  await page.getByRole('checkbox').check();
  await publish.click();
  await expect(page.locator('.publication [role=alert]')).toContainText('Repository verification');
  expect(fixture.rows.size).toBe(1);
  fixture.verifier = true;
  await page.getByLabel('Title', {exact:true}).fill('Updated draft');
  await publish.click();
  await expect(page).toHaveURL(/\/p\/[0-9a-f-]+$/);
  expect(fixture.rows.size).toBe(1);
  expect([...fixture.rows.values()][0]).toMatchObject({title:'Updated draft',state:'published'});
});

test('file selection explains size and alt requirements without sending invalid uploads', async ({page, context}) => {
  const fixture = await setupProjects(context);
  await page.goto('/submit?new=1');
  await fillProject(page);
  await save(page);
  const file = page.getByLabel('Screenshot file', {exact:true});
  for (const [size, reason] of [[0,'empty'], [2000001,'too large']] as const) {
    await file.setInputFiles({name:'photo.png', mimeType:'image/png', buffer:Buffer.alloc(size)});
    await expect(page.getByRole('alert')).toContainText(reason);
  }
  await file.setInputFiles({name:'photo.png', mimeType:'image/png', buffer:Buffer.alloc(23)});
  await page.getByRole('button',{name:'Upload screenshot'}).click();
  await expect(page.getByRole('alert')).toContainText('alt text');
  expect(fixture.uploadCalls).toBe(0);
});
