import { isRecord, uuid } from './media-contracts.ts';
import { serviceHeaders } from './service-headers.ts';
import { RepositoryError, boundedJson, repositoryAlias } from './repository-contracts.ts';
import { resolveRepository, type RepositoryWork } from './repository-provider.ts';
import type { RepositorySnapshot } from './repository-contracts.ts';
export interface RepositoryBackend { readonly rpc: (name: string, input: Readonly<Record<string, unknown>>, token?: string, signal?: AbortSignal) => Promise<unknown> }
export interface RepositoryConfiguration { readonly restUrl: string; readonly serviceKey: string; readonly allowedOrigin: string }
export function createRepositoryBackend(config: RepositoryConfiguration, fetcher: typeof fetch = fetch): RepositoryBackend {
  const url = new URL(config.restUrl);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'tryit-repository-rest', 'tryit-media-rest'].includes(url.hostname)))) throw new RepositoryError(503);
  const names = ['admit_repository', 'claim_repository', 'reserve_repository_attempt', 'observe_repository_quota', 'finish_repository', 'admit_project_repository', 'complete_project_repository'];
  return { rpc: async (name: string, input: Readonly<Record<string, unknown>>, token?: string, signal?: AbortSignal): Promise<unknown> => {
    if (!names.includes(name)) throw new RepositoryError(503);
    let response: Response;
    try { response = await fetcher(config.restUrl + '/rpc/' + name, { method: 'POST', headers: { ...serviceHeaders(config.serviceKey, token), 'content-type': 'application/json' },
      body: JSON.stringify(input), redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000) }); }
    catch { throw new RepositoryError(503); }
    if (!response.ok) {
      let body: unknown; try { body = await response.json(); } catch { throw new RepositoryError(503); }
      const code = isRecord(body) ? body['code'] : null;
      if(code==='P0409')throw new RepositoryError(409,'identity');
      throw new RepositoryError(code === '42501' || response.status === 401 ? 403 : code === '40001' || code === 'P0409' ? 409 : code === '22023' ? 400 : code === '54000' ? 429 : 503);
    }
    if (response.status === 204) return null;
    try { const body: unknown = await response.json(); return body; } catch { throw new RepositoryError(503); }
  } };
}
function parseWork(value: Record<string, unknown>): RepositoryWork {
  if (!uuid(value['jobId']) || typeof value['alias'] !== 'string' || (value['expectedId'] !== null && (typeof value['expectedId'] !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value['expectedId'])))
    || (value['etag'] !== null && typeof value['etag'] !== 'string') || (value['resourcePath'] !== null && typeof value['resourcePath'] !== 'string')) throw new RepositoryError(503);
  const raw = value['snapshot']; let snapshot: RepositorySnapshot | null = null;
  if (raw !== null) {
    if (!isRecord(raw) || typeof raw['repositoryId'] !== 'string' || typeof raw['canonicalUrl'] !== 'string' || typeof raw['fullName'] !== 'string'
      || (raw['description'] !== null && typeof raw['description'] !== 'string') || (raw['language'] !== null && typeof raw['language'] !== 'string')
      || typeof raw['stars'] !== 'number' || (raw['pushedAt'] !== null && typeof raw['pushedAt'] !== 'string') || typeof raw['fork'] !== 'boolean' || typeof raw['archived'] !== 'boolean') throw new RepositoryError(503);
    snapshot = { repositoryId: raw['repositoryId'], canonicalUrl: raw['canonicalUrl'], fullName: raw['fullName'], description: raw['description'], language: raw['language'], stars: raw['stars'], pushedAt: raw['pushedAt'], fork: raw['fork'], archived: raw['archived'] };
  }
  return { jobId: value['jobId'], alias: repositoryAlias(value['alias']), expectedId: value['expectedId'], etag: value['etag'], resourcePath: value['resourcePath'], snapshot };
}
export function createRepositoryHandler(backend: RepositoryBackend, allowedOrigin: string, providerFetch: typeof fetch = fetch): (request: Request) => Promise<Response> {
  if (new URL(allowedOrigin).origin !== allowedOrigin) throw new RepositoryError(503);
  return async (request: Request): Promise<Response> => {
    const headers = { 'access-control-allow-origin': allowedOrigin, 'access-control-allow-headers': 'authorization, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS',
      'cache-control': 'no-store', vary: 'Origin', 'x-content-type-options': 'nosniff' };
    try {
      if (request.headers.get('origin') !== allowedOrigin) throw new RepositoryError(403);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (request.method !== 'POST' || !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) throw new RepositoryError(400);
      const authorization = request.headers.get('authorization'); if (!authorization?.startsWith('Bearer ') || authorization.length > 8192) throw new RepositoryError(403);
      let body: unknown;
      try { body = await boundedJson(new Response(request.body), AbortSignal.timeout(3000), 4096); } catch { throw new RepositoryError(400); }
      if (!isRecord(body)) throw new RepositoryError(400);
      const scoped = 'projectId' in body;
      let ticket: unknown;
      if (scoped) {
        ticket = await backend.rpc('admit_project_repository', { input: body }, authorization.slice(7));
        if (ticket === null && body['purpose'] === 'refresh') return Response.json({status:'not_due'}, {headers});
      } else {
        if (Object.keys(body).length !== 1) throw new RepositoryError(400);
        let alias: string; try { alias = repositoryAlias(body['url']); } catch { throw new RepositoryError(400); }
        ticket = await backend.rpc('admit_repository', { input: { url: alias } }, authorization.slice(7));
      }
      if (!uuid(ticket)) throw new RepositoryError(503);
      const deadline = Date.now() + 6000;
      for (;;) {
        const claim = await backend.rpc('claim_repository', { ticket_id: ticket });
        if (!isRecord(claim)) throw new RepositoryError(503);
        if (claim['kind'] === 'done') return Response.json(scoped ? await backend.rpc('complete_project_repository', {ticket_id:ticket}) : claim['result'], { headers });
        if (claim['kind'] === 'run') {
          const work = parseWork(claim);
          const result = await resolveRepository(work, {
            reserve: async (signal): Promise<boolean> => (await backend.rpc('reserve_repository_attempt', { job_id: work.jobId }, undefined, signal)) === true,
            observe: async (observation, signal): Promise<void> => { await backend.rpc('observe_repository_quota', { job_id: work.jobId, observation }, undefined, signal); },
          }, providerFetch);
          await backend.rpc('finish_repository', { job_id: work.jobId, result });
          // Recheck the requesting session after provider I/O and before returning cached data.
          const current = await backend.rpc('claim_repository', { ticket_id: ticket });
          if (!isRecord(current) || current['kind'] !== 'done') throw new RepositoryError(503);
          return Response.json(scoped ? await backend.rpc('complete_project_repository', {ticket_id:ticket}) : current['result'], { headers });
        }
        if (claim['kind'] !== 'wait' || Date.now() >= deadline) throw new RepositoryError(503);
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
    } catch (error: unknown) {
      const status = error instanceof RepositoryError ? error.status : 503;
      return Response.json({ error: status === 400 ? 'invalid_repository' : status === 403 ? 'repository_denied' : status === 409 ? error instanceof RepositoryError&&error.reason==='identity'?'repository_identity':'repository_conflict' : status === 429 ? 'repository_budget' : 'repository_unavailable' }, { status, headers });
    }
  };
}
