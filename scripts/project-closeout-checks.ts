import { expect, type BrowserContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { writeFileSync } from 'node:fs';
import { imageFixture } from './media-fixtures.ts';
export interface JourneyFaults {
  loseReadAfterMutation: boolean;
  failOwnRead: boolean;
  uploadWait: Promise<void> | null;
  uploadStarted: (() => void) | null;
}
interface CloseoutOptions {
  readonly sql: (text: string) => string;
  readonly owner: BrowserContext;
  readonly peer: BrowserContext;
  readonly projectId: string;
  readonly githubId: string;
  readonly peerToken: string;
  readonly faults: JourneyFaults;
  readonly evidence: string;
}
async function fill(page: Page): Promise<void> {
  await page.getByLabel('Title', { exact: true }).fill('Image free closeout');
  await page.getByLabel('Tagline', { exact: true }).fill('No screenshot required');
  await page.getByLabel('Description', { exact: true }).fill('<script>window.closeoutXss=true</script>');
  await page.getByLabel('Tech tags', { exact: true }).fill('ts');
  await page.getByLabel('Live HTTPS URL', { exact: true }).fill('https://demo.example.com/image-free-closeout');
  await page.getByLabel('GitHub repository URL', { exact: true }).fill('https://github.com/fixture/image-free-closeout');
}
function assert(value: boolean, message: string): asserts value {
  if (!value)
    throw new Error(message);
}
export async function runProjectCloseoutChecks(options: CloseoutOptions): Promise<void> {
  const { sql, owner, peer, projectId, githubId, peerToken, faults, evidence } = options;
  const original = sql("select pg_get_functiondef('private.verify_project_repository(text,text,uuid,integer)'::regprocedure);");
  const firstPublication = sql(`select first_published_at from private.projects where id='${projectId}';`);
  const editor = await owner.newPage();
  const competing = await owner.newPage();
  await Promise.all([editor.goto(`http://127.0.0.1:4173/p/${projectId}/edit`), competing.goto(`http://127.0.0.1:4173/p/${projectId}/edit`)]);
  await expect(editor.getByLabel('Title', { exact: true })).toHaveValue('Native browser project');
  await expect(competing.getByLabel('Title', { exact: true })).toHaveValue('Native browser project');
  await competing.getByLabel('Tagline', { exact: true }).fill('My stale competing fields');
  await editor.getByLabel('Tagline', { exact: true }).fill('Committed in the first owner tab');
  faults.loseReadAfterMutation = true;
  await editor.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Retry last request', exact: true })).toBeVisible();
  const afterCommit = sql(`select revision from private.projects where id='${projectId}';`);
  await editor.setViewportSize({ width: 390, height: 844 });
  await editor.screenshot({ path: evidence + '/lost-reload-390.png', fullPage: true });
  await editor.getByRole('button', { name: 'Retry last request', exact: true }).click();
  await expect(editor.getByText('Changes saved.', { exact: true })).toBeVisible();
  assert(sql(`select revision from private.projects where id='${projectId}';`) === afterCommit, 'Retry incremented an already committed revision.');
  await competing.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(competing.getByText(/A newer saved version exists/)).toBeVisible();
  await expect(competing.getByLabel('Tagline', { exact: true })).toHaveValue('My stale competing fields');
  await competing.getByRole('button', { name: 'Remove screenshot', exact: true }).click();
  await expect(competing.getByText(/A newer saved version exists/)).toBeVisible();
  assert(sql(`select count(*) from private.project_images where project_id='${projectId}' and status='ready';`).trim() === '1', 'Stale owner removed an image.');
  const sample = imageFixture('png');
  await competing.getByLabel('Screenshot file', { exact: true }).setInputFiles({ name: 'fixture.png', mimeType: sample.mime, buffer: Buffer.from(sample.bytes) });
  await competing.getByLabel('Screenshot alt text', { exact: true }).fill('Stale upload');
  await competing.getByRole('button', { name: 'Upload screenshot', exact: true }).click();
  await expect(competing.getByRole('alert').filter({ hasText: /Screenshot upload could not be confirmed/ })).toBeVisible();
  assert(sql(`select count(*) from private.project_images where project_id='${projectId}' and status='ready';`).trim() === '1', 'Stale upload adopted another text revision.');
  await competing.setViewportSize({ width: 320, height: 844 });
  await competing.screenshot({ path: evidence + '/concurrent-owner-320.png', fullPage: true });
  await competing.close();
  let release: () => void = () => {
    throw new Error('Upload gate not set.');
  };
  let started: () => void = () => {
    throw new Error('Upload witness not set.');
  };
  const observed = new Promise<void>(resolve => {
    started = resolve;
  });
  faults.uploadStarted = started;
  faults.uploadWait = new Promise<void>(resolve => {
    release = resolve;
  });
  try {
    await editor.getByLabel('Screenshot file', { exact: true }).setInputFiles({ name: 'slow.png', mimeType: sample.mime, buffer: Buffer.from(sample.bytes) });
    await editor.getByLabel('Screenshot alt text', { exact: true }).fill('Delayed checked screenshot');
    await editor.getByRole('button', { name: 'Upload screenshot', exact: true }).click();
    await observed;
    await expect(editor.getByRole('progressbar', { name: 'Screenshot upload' })).toBeVisible();
    await expect(editor.getByLabel('Title', { exact: true })).toBeDisabled();
    await expect(editor.getByRole('button', { name: 'Publish project', exact: true })).toBeDisabled();
    await editor.screenshot({ path: evidence + '/slow-upload-390.png' });
  }
  finally {
    release();
    faults.uploadWait = null;
    faults.uploadStarted = null;
  }
  await expect(editor.getByText('Screenshot saved.', { exact: true })).toBeVisible({ timeout: 20000 });
  assert(sql(`select count(*) from private.project_images where project_id='${projectId}' and status='ready';`).trim() === '2', 'Delayed upload did not create exactly one checked image.');
  await editor.getByLabel('Screenshot file', { exact: true }).setInputFiles({ name: 'malicious.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('<svg onload="window.closeoutXss=true"/>') });
  await editor.getByLabel('Screenshot alt text', { exact: true }).fill('Rejected active content');
  await editor.getByRole('button', { name: 'Upload screenshot', exact: true }).click();
  await expect(editor.getByRole('alert').filter({ hasText: /Screenshot upload could not be confirmed/ })).toBeVisible();
  assert(sql(`select count(*) from private.project_images where project_id='${projectId}' and status='ready';`).trim() === '2', 'Malicious bytes became a ready screenshot.');
  await editor.getByRole('button', { name: 'Clear selected screenshot' }).click();
  try {
    await editor.getByRole('checkbox').check();
    await editor.getByRole('button', { name: 'Publish project', exact: true }).click();
    await expect(editor).toHaveURL(`http://127.0.0.1:4173/p/${projectId}`);
    sql("update private.repository_accounts set last_admitted=clock_timestamp()-interval '31 seconds';");
    const creation = await owner.newPage();
    await creation.goto('http://127.0.0.1:4173/submit?new=1');
    await fill(creation);
    await creation.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(creation.getByText('Draft saved.', { exact: true })).toBeVisible();
    await creation.getByRole('checkbox').check();
    await creation.getByRole('button', { name: 'Publish project', exact: true }).click();
    await expect(creation.getByRole('heading', { name: 'Image free closeout', exact: true })).toBeVisible();
    await expect(creation.locator('.project-gallery')).toHaveCount(0);
    assert(sql("select count(*) from private.project_images i join private.projects p on p.id=i.project_id where p.title='Image free closeout';").trim() === '0', 'Image-free publication allocated image rows.');
    await creation.close();
  }
  finally {
    assert(sql("select pg_get_functiondef('private.verify_project_repository(text,text,uuid,integer)'::regprocedure);")===original,'Native UI changed the trusted verifier.');
  }
  const feed = await peer.newPage();
  const profile = await peer.newPage();
  const detail = await peer.newPage();
  await Promise.all([feed.goto('http://127.0.0.1:4173/?q=Native%20browser&tag=ts'), profile.goto(`http://127.0.0.1:4173/u/${githubId}`), detail.goto(`http://127.0.0.1:4173/p/${projectId}`)]);
  for (const page of [feed, profile])
    await expect(page.getByRole('link', { name: 'Native browser project', exact: true })).toBeVisible();
  await expect(detail.getByRole('heading', { name: 'Native browser project', exact: true })).toBeVisible();
  await expect(detail.locator('.project-gallery li')).toHaveCount(2);
  for (const item of await detail.locator('.project-gallery li').all()) {
    await item.scrollIntoViewIfNeeded();
    await expect(item.getByRole('img')).toBeVisible();
  }
  const imageId = sql(`select id from private.project_images where project_id='${projectId}' and status='ready' order by position limit 1;`).trim();
  assert(/^[0-9a-f-]{36}$/.test(imageId), 'Invalid fixture image ID.');
  const endpoint = `http://127.0.0.1:54326/media-access?imageId=${imageId}&variant=display`;
  const signed = await fetch(endpoint, { headers: { Authorization: `Bearer ${peerToken}` }, signal: AbortSignal.timeout(12000) });
  assert(signed.ok, 'Active peer could not read published media.');
  const body: unknown = await signed.json();
  assert(typeof body === 'object' && body !== null && 'url' in body && typeof body.url === 'string' && 'expiresIn' in body && body.expiresIn === 60, 'Native signing contract changed.');
  const oldUrl = body.url;
  await detail.setViewportSize({ width: 320, height: 844 });
  expect((await new AxeBuilder({ page: detail }).analyze()).violations).toEqual([]);
  await detail.screenshot({ path: evidence + '/published-detail-320.png', fullPage: true });
  await editor.getByRole('link', { name: 'Edit project', exact: true }).click();
  await editor.getByRole('button', { name: 'Withdraw listing', exact: true }).click();
  await editor.getByRole('button', { name: 'Confirm withdrawal', exact: true }).click();
  await expect(editor).toHaveURL('http://127.0.0.1:4173/submit');
  for (const page of [feed, profile, detail])
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(feed.locator('.project-card')).toHaveCount(0);
  await expect(profile.getByRole('link', { name: 'Image free closeout', exact: true })).toBeVisible();
  await expect(profile.getByRole('link', { name: 'Native browser project', exact: true })).toHaveCount(0);
  await expect(detail.getByRole('heading', { name: 'Project unavailable' })).toBeVisible();
  await expect(detail.getByRole('img')).toHaveCount(0);
  const fresh = await fetch(endpoint, { headers: { Authorization: `Bearer ${peerToken}` }, signal: AbortSignal.timeout(12000) });
  assert(fresh.status === 403, 'Withdrawal permitted fresh peer signing.');
  const residual = await fetch(oldUrl, { signal: AbortSignal.timeout(12000) });
  assert(residual.ok, 'Documented residual signature window missing.');
  await residual.body?.cancel();
  assert(sql(`select first_published_at from private.projects where id='${projectId}';`) === firstPublication, 'Republish/withdraw moved first publication.');
  await detail.screenshot({ path: evidence + '/withdrawn-detail-320.png', fullPage: true });
  await profile.setViewportSize({width:1440,height:1000});
  await profile.screenshot({ path: evidence + '/withdrawn-profile-1440.png', fullPage: true });
  await feed.goto('http://127.0.0.1:4173/?q=Image%20free&tag=ts');
  await feed.getByRole('link', { name: 'Image free closeout', exact: true }).click();
  await expect(feed.getByText('<script>window.closeoutXss=true</script>', { exact: true })).toBeVisible();
  expect(await feed.evaluate(() => 'closeoutXss' in window)).toBe(false);
  await expect(feed.locator('.project-gallery')).toHaveCount(0);
  await feed.setViewportSize({ width: 320, height: 844 });
  expect((await new AxeBuilder({ page: feed }).analyze()).violations).toEqual([]);
  expect(await feed.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await feed.screenshot({ path: evidence + '/image-free-detail-320.png', fullPage: true });
  writeFileSync(evidence + '/closeout-native-proof.json', JSON.stringify({ authenticatedContexts: 2, competingOwnerTabs: 2, acknowledgedSaveLostReload: true, staleSaveAndMediaDenied: true, delayedCheckedUpload: true, activeBytesRejected: true, imageFreePublish: true, withdrawal: ['feed', 'profile', 'detail', 'fresh media signing'], residualSignedWindowSeconds: 60, firstPublicationPreserved: true, axeViolations: 0 }, null, 2));
  process.stdout.write('Native 3E closeout: two authenticated sessions, owner-tab save/media conflicts, lost reload retry, delayed checked upload, malicious byte rejection, image-free publish and feed/profile/detail/media withdrawal passed.\n');
}
