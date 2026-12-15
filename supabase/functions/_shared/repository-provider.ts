import { isRecord } from './media-contracts.ts';
import { apiPath, boundedJson, parseRepository, quotaObservation, safeApiUrl, safeEtag, type QuotaObservation, type RepositoryOutcome } from './repository-contracts.ts';
import type { RepositorySnapshot } from './repository-contracts.ts';
export interface RepositoryWork {
  readonly jobId: string;
  readonly alias: string;
  readonly expectedId: string | null;
  readonly etag: string | null;
  readonly resourcePath: string | null;
  readonly snapshot: RepositorySnapshot | null;
}
export interface ProviderControl {
  readonly reserve: (signal: AbortSignal) => Promise<boolean>;
  readonly observe: (observation: QuotaObservation, signal: AbortSignal) => Promise<void>;
}
export async function resolveRepository(work: RepositoryWork, control: ProviderControl, fetcher: typeof fetch = fetch): Promise<RepositoryOutcome> {
  const deadline = Date.now() + 5000; const signal = AbortSignal.timeout(5000); let url = 'https://api.github.com' + apiPath(work.alias);
  const visited = new Set<string>(); let redirectedId: string | null = null;
  const outcome = (status: RepositoryOutcome['status']): RepositoryOutcome => ({ status, snapshot: null, etag: null, resourcePath: new URL(url).pathname });
  try {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (visited.has(url)) return outcome('malformed'); visited.add(url);
    if (!await control.reserve(signal)) return outcome('rate_limited');
    const remaining = deadline - Date.now(); if (remaining <= 0) return outcome('unavailable');
    const headers = new Headers({ Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10', 'User-Agent': 'Tryit-public-repository-metadata' });
    const conditional = work.snapshot !== null && work.etag !== null && work.resourcePath === new URL(url).pathname;
    if (conditional) headers.set('If-None-Match', work.etag);
    let response: Response;
    try { response = await fetcher(url, { method: 'GET', headers, redirect: 'manual', signal }); }
    catch { if (!signal.aborted) await control.observe({ remaining: null, resetAt: null, retryAt: null, limited: false }, signal); return outcome('unavailable'); }
    let observation = quotaObservation(response.headers, response.status, Date.now());
    if (response.status === 403) {
      let errorBody: unknown;
      try { errorBody = await boundedJson(response, signal); }
      catch { errorBody = null; }
      if (isRecord(errorBody) && typeof errorBody['message'] === 'string' && /rate limit/i.test(errorBody['message']))
        observation = { ...observation, limited: true, retryAt: observation.retryAt ?? new Date(Date.now() + 60_000).toISOString() };
    }
    if (response.status >= 500) observation = { ...observation, retryAt: observation.retryAt ?? new Date(Date.now() + 60_000).toISOString() };
    await control.observe(observation, signal);
    if (response.status === 429 || (response.status === 403 && observation.limited)) return outcome('rate_limited');
    if (response.status === 403 || response.status === 404) return outcome('inaccessible');
    if ([301, 302, 307, 308].includes(response.status)) {
      const location = response.headers.get('location'); await response.body?.cancel();
      if (!location) return outcome('malformed');
      try {
        const target = safeApiUrl(location);
        if (target.repositoryId !== null) {
          if ((redirectedId !== null && redirectedId !== target.repositoryId) || (work.expectedId !== null && work.expectedId !== target.repositoryId)) return outcome('identity_mismatch');
          redirectedId = target.repositoryId;
        }
        url = target.url;
      } catch { return outcome('malformed'); }
      continue;
    }
    if (response.status === 304) {
      if (!conditional || work.expectedId !== work.snapshot.repositoryId || (redirectedId !== null && redirectedId !== work.snapshot.repositoryId)) return outcome('malformed');
      return { ...outcome('not_modified'), etag: work.etag };
    }
    if (response.status !== 200) { await response.body?.cancel(); return outcome('unavailable'); }
    try {
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) return outcome('malformed');
      const body = await boundedJson(response, signal);
      if (isRecord(body) && (body['private'] === true || body['visibility'] === 'private' || body['visibility'] === 'internal')) return outcome('inaccessible');
      const snapshot = parseRepository(body);
      if ((work.expectedId !== null && snapshot.repositoryId !== work.expectedId) || (redirectedId !== null && snapshot.repositoryId !== redirectedId)) return outcome('identity_mismatch');
      const target = safeApiUrl(url);
      if (target.repositoryId !== null ? target.repositoryId !== snapshot.repositoryId : new URL(url).pathname.toLowerCase() !== apiPath(snapshot.canonicalUrl).toLowerCase()) return outcome('malformed');
      if (signal.aborted) return outcome('unavailable');
      return { status: 'verified', snapshot, etag: safeEtag(response.headers.get('etag')), resourcePath: new URL(url).pathname };
    } catch { return outcome(signal.aborted ? 'unavailable' : 'malformed'); }
  }
  return outcome('malformed');
  } catch { return outcome('unavailable'); }
}
