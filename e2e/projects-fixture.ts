import type { Engagement, VoteInput, OwnVote } from '../src/features/engagement/contracts';
import type { BrowserContext, Route } from './fixtures';
import { expect } from './fixtures';
import type { RepositoryView } from '../src/features/repositories/contracts';
import { parseProjectMutation, type OwnedProject } from '../src/features/projects/contracts';
import { parseCursor, record, type Cursor, type ListedProject, type OwnedImage, type SearchInput } from '../src/features/projects/queries';
export const makerId = '900000000000001';
export const origin = 'https://abcdefghijklmnopqrst.supabase.co';
const profile = { displayName: 'Fixture maker', githubId: makerId, githubUsername: 'fixture-maker' };
export function project(n: number): OwnedProject { return { projectId: `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`, title: `Project ${String(n).padStart(2, '0')}`, tagline: 'A compact synthetic demo', description: 'Synthetic description <script>window.fixtureXss=true</script>', tags: ['ts'], liveUrl: `https://demo.example.com/${String(n)}`, repositoryUrl: `https://github.com/fixture/repo${String(n)}`, state: 'published', visibility: 'visible', revision: 1, firstPublishedAt: '2026-12-15T01:00:00.123456Z' }; }
export interface ProjectFixture {
  readonly rows: Map<string, OwnedProject>;
  readonly images: Map<string, readonly OwnedImage[]>;
  readonly searches: SearchInput[];
  readonly metadata: Map<string,RepositoryView>;
  readonly repositoryRequests: Readonly<Record<string,unknown>>[];
  refreshView: RepositoryView|null;
  repositoryNotDue:boolean;
  repositoryReads: number;
  repositoryWait: Promise<void>|null;
  readonly votes: Map<string, OwnVote>;
  readonly voteInputs: VoteInput[];
  readonly clickInputs: string[];
  voteWait: Promise<void> | null;
  loseVoteReply: boolean;
  failEngagement: boolean;
  failClick: boolean;
  verifier: boolean;
  lostReply: boolean;
  failSearch: boolean;
  uploadFailure: boolean;
  uploadWait: Promise<void> | null;
  uploadCalls: number;
  status: 'active' | 'pending' | 'suspended';
}
function parseSearch(value: unknown): SearchInput {
  if (!record(value) || typeof value['q'] !== 'string' || typeof value['tag'] !== 'string' || typeof value['limit'] !== 'number' || (value['makerGithubId'] !== null && typeof value['makerGithubId'] !== 'string'))
    throw new Error('Invalid search fixture input.');
  return { q: value['q'], tag: value['tag'], limit: value['limit'], makerGithubId: value['makerGithubId'], cursor: parseCursor(value['cursor']), snapshot: parseCursor(value['snapshot']) };
}
function compare(a: Cursor, b: Cursor): number { return a.publishedAt.localeCompare(b.publishedAt) || a.id.localeCompare(b.id); }
export async function setupProjects(context: BrowserContext, member = true, peer = false): Promise<ProjectFixture> {
  const fixture: ProjectFixture = { rows: new Map(), images: new Map(), searches: [], metadata:new Map(),repositoryRequests:[],refreshView:null,repositoryNotDue:false,repositoryReads:0,repositoryWait:null, votes: new Map(), voteInputs: [], clickInputs: [], voteWait: null, loseVoteReply: false, failEngagement: false, failClick: false, verifier: false, lostReply: false, failSearch: false, uploadFailure: false, uploadWait: null, uploadCalls: 0, status: 'active' };
  const memberProfile = peer ? { displayName: 'Fixture peer', githubId: '900000000000002', githubUsername: 'fixture-peer' } : profile;
  const voteReceipts = new Map<string, string>();
  const receipts = new Map<string, OwnedProject>();
  if (member) {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', created_at: '2026-12-15T00:00:00Z', app_metadata: { provider: 'github', providers: ['github'] }, user_metadata: {} };
    const token = [Buffer.from('{"alg":"HS256"}').toString('base64url'), Buffer.from(JSON.stringify({ sub: user.id, exp, role: 'authenticated' })).toString('base64url'), Buffer.from('synthetic-signature').toString('base64url')].join('.');
    await context.addInitScript(session => { localStorage.setItem('tryit.auth', JSON.stringify(session)); }, { access_token: token, refresh_token: 'synthetic-refresh', expires_at: exp, expires_in: 3600, token_type: 'bearer', user });
  }
  function visible(row: OwnedProject): boolean { return row.state === 'published' && row.visibility === 'visible' && fixture.status === 'active'; }
  function listing(row: OwnedProject): ListedProject {
    if (!row.firstPublishedAt)
      throw new Error('Unpublished listing fixture.');
    const repository = fixture.metadata.get(row.projectId);
    const repositorySummary = repository?.snapshot && repository.checkedAt && (repository.status === 'verified' || repository.status === 'stale') ? {stars: repository.snapshot.stars, canonicalUrl: repository.snapshot.canonicalUrl, checkedAt: repository.checkedAt, stale: repository.status === 'stale'} : null;
    return { repositorySummary, projectId: row.projectId, title: row.title, tagline: row.tagline, description: row.description, tags: row.tags, liveUrl: row.liveUrl, repositoryUrl: ['inaccessible','identity_mismatch'].includes(fixture.metadata.get(row.projectId)?.status??'')?'':row.repositoryUrl, firstPublishedAt: row.firstPublishedAt, makerGithubId: makerId, makerGithubUsername: profile.githubUsername, makerDisplayName: profile.displayName, images: (fixture.images.get(row.projectId) ?? []).filter(image => image.status === 'ready').map(image => ({ ...image, projectId: row.projectId, position: image.position === 1 ? 1 : image.position === 2 ? 2 : 3, displayWidth: 1, displayHeight: 1, thumbnailWidth: 1, thumbnailHeight: 1 })) };
  }
  await context.route(`${origin}/**`, async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
    const reply = async (value: unknown, status = 200): Promise<void> => { await route.fulfill({ status, json: value, headers }); };
    const deny = async (code: string): Promise<void> => { await reply({ code }, code === '40001' ? 409 : code === '55000' ? 503 : 403); };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }
    if (path.endsWith('/get_operating_status')) { await reply({participationPaused:false,message:'',revision:0,changedAt:'2026-12-16T00:00:00Z'}); return; }
    if (path.endsWith('/activate_github_account')) {
      await reply({ status: fixture.status, ...fixture.status === 'active' ? { profile: memberProfile } : {} });
      return;
    }
    if (path === '/rest/v1/profiles') {
      await reply(fixture.status === 'active' ? [{ display_name: profile.displayName, github_id: makerId, github_username: profile.githubUsername }] : []);
      return;
    }
    if (path.includes('/storage/v1/object/sign/')) {
      await route.fulfill({ body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1sAAAAASUVORK5CYII=', 'base64'), contentType: 'image/png', headers });
      return;
    }
    if (path.endsWith('/media-access')) {
      if (request.method() === 'GET') {
        await reply({ url: `${origin}/storage/v1/object/sign/project-screenshots/fixture.jpg?token=synthetic`, expiresIn: 60 });
        return;
      }
      const body: unknown = request.postDataJSON();
      if (!record(body))
        throw new Error('Invalid removal.');
      for (const [id, images] of fixture.images) {
        const row = fixture.rows.get(id);
        if (row && images.some(image => image.imageId === body['imageId'])) {
          if (body['expectedRevision'] !== row.revision) {
            await deny('40001');
            return;
          }
          fixture.images.set(id, images.filter(image => image.imageId !== body['imageId']));
          fixture.rows.set(id, { ...row, revision: row.revision + 1 });
        }
      }
      await reply({ removed: true });
      return;
    }
    if (path.endsWith('/process-image')) {
      fixture.uploadCalls += 1;
      if (fixture.uploadWait)
        await fixture.uploadWait;
      if (fixture.uploadFailure) {
        fixture.uploadFailure = false;
        await route.abort('failed');
        return;
      }
      const match = /name="metadata"\r\n\r\n([^\r]+)/.exec(request.postDataBuffer()?.toString() ?? '');
      const encoded = match?.[1];
      if (!encoded)
        throw new Error('Missing upload metadata.');
      const input: unknown = JSON.parse(encoded);
      if (!record(input) || typeof input['projectId'] !== 'string' || typeof input['requestId'] !== 'string' || typeof input['alt'] !== 'string')
        throw new Error('Invalid upload metadata.');
      const row = fixture.rows.get(input['projectId']);
      if (!row || row.revision !== input['expectedRevision']) {
        await deny('40001');
        return;
      }
      const images = fixture.images.get(row.projectId) ?? [];
      const image: OwnedImage = { imageId: crypto.randomUUID(), requestId: input['requestId'], position: images.length + 1, alt: input['alt'], status: 'ready' };
      fixture.images.set(row.projectId, [...images, image]);
      fixture.rows.set(row.projectId, { ...row, revision: row.revision + 1 });
      await reply({ imageId: image.imageId, status: 'ready' });
      return;
    }
    const body: unknown = request.postDataJSON();
    if (!record(body))
      throw new Error('Invalid RPC body.');
    if(path.endsWith('/repository-metadata')){
      if(!member||fixture.status!=='active'){await deny('42501');return;}
      fixture.repositoryRequests.push(body);
      if(body['purpose']==='refresh'&&typeof body['projectId']==='string'){const previous=fixture.metadata.get(body['projectId']);if(previous)fixture.metadata.set(body['projectId'],{...previous,refreshAllowed:false,nextRefreshAt:'2026-12-16T00:00:00Z'});}
      if(fixture.repositoryWait)await fixture.repositoryWait;
      if(body['purpose']==='refresh'&&typeof body['projectId']==='string'&&fixture.refreshView)fixture.metadata.set(body['projectId'],fixture.refreshView);
      if(body['purpose']==='refresh'&&fixture.repositoryNotDue){await reply({status:'not_due'});return;}
      await reply({status:body['purpose']==='refresh'?(fixture.refreshView?.status==='identity_mismatch'?'identity_mismatch':fixture.refreshView?.status==='inaccessible'?'inaccessible':fixture.refreshView?.status==='verified'?'verified':'unavailable'):fixture.verifier?'verified':'unavailable'});return;
    }
    if(path.endsWith('/get_inbox_unread')){if(!member||fixture.status!=='active'){await deny('42501');return;}await reply({unread:0,asOf:'2026-12-15T10:00:00Z'});return;}
    if(path.endsWith('/list_project_comments')){
      const input=record(body['input'])?body['input']:{};
      const row=typeof input['projectId']==='string'?fixture.rows.get(input['projectId']):undefined;
      await reply(row&&visible(row)?{projectId:row.projectId,asOf:'2026-12-15T10:00:00Z',contributors:0,roots:[],nextCursor:null}:null);return;
    }
    if (['/get_project_engagement','/set_project_vote','/record_project_click'].some(suffix => path.endsWith(suffix))) {
      const input = record(body['input']) ? body['input'] : body;
      const id = typeof input['projectId'] === 'string' ? input['projectId'] : typeof input['project_id'] === 'string' ? input['project_id'] : '';
      const row = fixture.rows.get(id);
      if (!row || !visible(row)) { if (path.endsWith('/get_project_engagement')) await reply(null); else await deny('42501'); return; }
      const authenticated = member && request.headers()['authorization'] !== undefined;
      if (authenticated && fixture.status !== 'active') { await deny('42501'); return; }
      const summary = (): Engagement => ({ projectId: id, asOf: '2026-12-15T10:00:00Z', publishedAt: row.firstPublishedAt ?? '2026-12-15T01:00:00Z', votes: fixture.votes.get(id)?.on ? 1 : 0, feedbackContributors: 0,
        ownVote: authenticated ? fixture.votes.get(id) ?? { on: false, revision: 0 } : null,
        clicks: authenticated && !peer ? { accounts: new Set(fixture.clickInputs).size, firstDate: fixture.clickInputs.length ? '2026-12-15' : null, lastDate: fixture.clickInputs.length ? '2026-12-15' : null, dates: fixture.clickInputs.length ? [{date:'2026-12-15',accounts:1}] : [], moreDates:false } : null });
      if (path.endsWith('/get_project_engagement')) { if (fixture.failEngagement) await route.abort('failed'); else await reply(summary()); return; }
      if (!authenticated || !peer) { await deny('42501'); return; }
      if (path.endsWith('/record_project_click')) { fixture.clickInputs.push(id); if(fixture.failClick) await route.abort('failed'); else await reply(fixture.clickInputs.filter(value => value===id).length===1); return; }
      if (typeof input['requestId'] !== 'string' || typeof input['on'] !== 'boolean' || typeof input['expectedRevision'] !== 'number') throw new Error('Invalid vote fixture request.');
      const vote: VoteInput = { projectId:id, requestId:input['requestId'], on:input['on'], expectedRevision:input['expectedRevision'] };
      fixture.voteInputs.push(vote);
      if (fixture.voteWait) await fixture.voteWait;
      const receipt=voteReceipts.get(vote.requestId);
      if(receipt && receipt!==JSON.stringify(vote)){await deny('22023');return;}
      if(!receipt){const current=fixture.votes.get(id)??{on:false,revision:0};if(current.revision!==vote.expectedRevision){await deny('40001');return;}
        fixture.votes.set(id,{on:vote.on,revision:current.revision+Number(current.on!==vote.on)});voteReceipts.set(vote.requestId,JSON.stringify(vote));}
      if(fixture.loseVoteReply){fixture.loseVoteReply=false;await route.abort('failed');return;}
      await reply(summary());return;
    }
    if(path.endsWith('/get_project_repository')){
      fixture.repositoryReads+=1;
      const row=typeof body['project_id']==='string'?fixture.rows.get(body['project_id']):undefined;
      if(!row||!visible(row)){await reply(null);return;}
      await reply(fixture.metadata.get(row.projectId)??{status:'verified',snapshot:{repositoryId:'555',canonicalUrl:row.repositoryUrl,fullName:row.repositoryUrl.slice(19),description:'Synthetic repository description',language:'TypeScript',stars:7,pushedAt:null,fork:false,archived:false},checkedAt:'2026-12-15T00:00:00Z',nextRefreshAt:'2026-12-16T00:00:00Z',refreshAllowed:false,refreshPending:false});return;
    }
    if (path.endsWith('/list_public_projects')) {
      if (fixture.failSearch) {
        await reply({}, 503);
        return;
      }
      const input = parseSearch(body['input']);
      fixture.searches.push(input);
      const rows = [...fixture.rows.values()].filter(row => visible(row) && row.title.toLowerCase().includes(input.q.toLowerCase()) && (!input.tag || row.tags.includes(input.tag)) && (!input.makerGithubId || input.makerGithubId === makerId)).map(listing).sort((a, b) => compare({ id: b.projectId, publishedAt: b.firstPublishedAt }, { id: a.projectId, publishedAt: a.firstPublishedAt }));
      const first = rows[0];
      const snapshot = input.snapshot ?? (first ? { id: first.projectId, publishedAt: first.firstPublishedAt } : null);
      const filtered = rows.filter(row => (!snapshot || compare({ id: row.projectId, publishedAt: row.firstPublishedAt }, snapshot) <= 0) && (!input.cursor || compare({ id: row.projectId, publishedAt: row.firstPublishedAt }, input.cursor) < 0));
      const page = filtered.slice(0, input.limit);
      const last = page.at(-1);
      await reply({ projects: page, snapshot, nextCursor: filtered.length > input.limit && last ? { id: last.projectId, publishedAt: last.firstPublishedAt } : null });
      return;
    }
    if (path.endsWith('/get_public_project')) {
      const row = typeof body['project_id'] === 'string' ? fixture.rows.get(body['project_id']) : undefined;
      await reply(row && visible(row) ? listing(row) : null);
      return;
    }
    if (!member || fixture.status !== 'active') {
      await deny('42501');
      return;
    }
    expect(request.headers()['authorization']).toMatch(/^Bearer /);
    if (path.endsWith('/list_own_projects')) {
      await reply([...fixture.rows.values()].filter(row => row.state !== 'deleted'));
      return;
    }
    if (path.endsWith('/get_own_project')) {
      await reply(typeof body['project_id'] === 'string' ? fixture.rows.get(body['project_id']) ?? null : null);
      return;
    }
    if (path.endsWith('/get_own_project_images')) {
      await reply(typeof body['project_id'] === 'string' ? fixture.images.get(body['project_id']) ?? [] : []);
      return;
    }
    if (path.endsWith('/mutate_project')) {
      const input = parseProjectMutation(body['input']);
      const cached = receipts.get(input.requestId);
      if (cached) {
        await reply(cached);
        return;
      }
      const old = fixture.rows.get(input.projectId);
      if (input.action !== 'create' && (!old || old.visibility !== 'visible')) {
        await deny('42501');
        return;
      }
      if ((old?.revision ?? 0) !== input.expectedRevision) {
        await deny('40001');
        return;
      }
      if (input.action !== 'create' && !old)
        throw new Error('Missing owner fixture.');
      if (input.action === 'publish' && !fixture.verifier) {
        await deny('55000');
        return;
      }
      const row: OwnedProject = input.action === 'create' ? { ...input.fields, projectId: input.projectId, state: 'draft', visibility: 'visible', revision: 0, firstPublishedAt: null } : old ? { ...old, ...input.action === 'save' ? input.fields : {}, revision: old.revision + 1, state: input.action === 'publish' ? 'published' : input.action === 'withdraw' ? 'withdrawn' : input.action === 'delete' ? 'deleted' : old.state, firstPublishedAt: input.action === 'publish' ? (old.firstPublishedAt ?? '2026-12-15T03:00:00.123456Z') : old.firstPublishedAt } : (() => { throw new Error('Missing owner fixture.'); })();
      fixture.rows.set(row.projectId, row);
      receipts.set(input.requestId, row);
      if (fixture.lostReply) {
        fixture.lostReply = false;
        await route.abort('failed');
        return;
      }
      await reply(row);
      return;
    }
    await route.fallback();
  });
  return fixture;
}
