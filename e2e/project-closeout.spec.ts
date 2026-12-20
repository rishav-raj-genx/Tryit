import { imageFixture } from '../scripts/media-fixtures';
import { test, expect } from './fixtures';
import { project, setupProjects, origin } from './projects-fixture';

test('media cannot silently adopt a competing text revision',async({page,context})=>{
 const fixture=await setupProjects(context);const row={...project(1),state:'draft' as const,firstPublishedAt:null};fixture.rows.set(row.projectId,row);
 await page.goto(`/p/${row.projectId}/edit`);await page.getByLabel('Title',{exact:true}).fill('My unsaved title');fixture.rows.set(row.projectId,{...row,title:'Other tab saved title',revision:2});
 await page.getByLabel('Screenshot file',{exact:true}).setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:Buffer.from(imageFixture('png').bytes)});await page.getByLabel('Screenshot alt text',{exact:true}).fill('Fixture screenshot');await page.getByRole('button',{name:'Upload screenshot',exact:true}).click();
 await expect(page.getByRole('alert').filter({hasText:/The saved project changed/})).toBeVisible();expect(fixture.images.get(row.projectId)??[]).toHaveLength(0);
 await page.getByRole('button',{name:'Clear selected screenshot',exact:true}).click();await page.getByRole('button',{name:'Save draft',exact:true}).click();await expect(page.getByText(/A newer saved version exists/)).toBeVisible();expect(fixture.rows.get(row.projectId)?.title).toBe('Other tab saved title');await expect(page.getByLabel('Title',{exact:true})).toHaveValue('My unsaved title');
});

test('acknowledged mutation with a lost reload keeps its exact retry',async({page,context})=>{
 const fixture=await setupProjects(context);let loseRead=true;
 await context.route(`${origin}/rest/v1/rpc/get_own_project`,async route=>{if(loseRead){loseRead=false;await route.abort('failed');}else await route.fallback();});
 await page.goto('/submit?new=1');await page.getByLabel('Title',{exact:true}).fill('Unconfirmed saved draft');await page.getByRole('button',{name:'Save draft',exact:true}).click();
 await expect(page.getByRole('button',{name:'Retry last request',exact:true})).toBeVisible();expect(fixture.rows.size).toBe(1);await page.getByRole('button',{name:'Retry last request',exact:true}).click();await expect(page.getByText('Draft saved.',{exact:true})).toBeVisible();expect(fixture.rows.size).toBe(1);expect([...fixture.rows.values()][0]?.revision).toBe(0);
});

test('a text edit during accepted media work requires explicit reconciliation',async({page,context})=>{
 const fixture=await setupProjects(context);const row={...project(1),state:'draft' as const,firstPublishedAt:null};fixture.rows.set(row.projectId,row);let changed=false;
 await context.route(`${origin}/rest/v1/rpc/get_own_project`,async route=>{if(fixture.uploadCalls===1&&!changed){changed=true;const current=fixture.rows.get(row.projectId);if(!current)throw new Error('Missing fixture.');fixture.rows.set(row.projectId,{...current,title:'Saved during image processing',revision:current.revision+1});}await route.fallback();});
 await page.goto(`/p/${row.projectId}/edit`);await expect(page.getByLabel('Title',{exact:true})).toHaveValue(row.title);await page.getByLabel('Screenshot file',{exact:true}).setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:Buffer.from(imageFixture('png').bytes)});await page.getByLabel('Screenshot alt text',{exact:true}).fill('Accepted screenshot');await page.getByRole('button',{name:'Upload screenshot',exact:true}).click();
 await expect(page.getByRole('heading',{name:/Saved version · revision/})).toBeVisible();await expect(page.getByLabel('Title',{exact:true})).toHaveValue(row.title);await page.getByRole('button',{name:'Save draft',exact:true}).click();await expect(page.getByText(/A newer saved version exists/)).toBeVisible();expect(fixture.rows.get(row.projectId)?.title).toBe('Saved during image processing');await page.getByRole('button',{name:'Use saved version',exact:true}).click();await expect(page.getByLabel('Title',{exact:true})).toHaveValue('Saved during image processing');
});
