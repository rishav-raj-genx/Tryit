import { describe, expect, it, vi } from 'vitest';
import { repositoryAlias as browserAlias } from '../../src/features/repositories/contracts';
import { apiPath, boundedJson, parseRepository, quotaObservation, repositoryAlias, safeApiUrl, safeEtag, type QuotaObservation } from '../../supabase/functions/_shared/repository-contracts';
import { resolveRepository, type ProviderControl, type RepositoryWork } from '../../supabase/functions/_shared/repository-provider';
import { createRepositoryBackend, createRepositoryHandler, type RepositoryBackend } from '../../supabase/functions/_shared/repository-handler';
const raw = { id: 123, name: 'Repo', full_name: 'Fixture/Repo', owner: { login: 'Fixture' }, html_url: 'https://github.com/Fixture/Repo', private: false, visibility: 'public',
    fork: false, archived: false, description: null, language: null, stargazers_count: 12, pushed_at: null };
const work: RepositoryWork = { jobId: '30000000-0000-4000-8000-000000000001', alias: 'https://github.com/fixture/repo', expectedId: null, etag: null, resourcePath: null, snapshot: null };
function quota(extra: Readonly<Record<string, string>> = {}): Headers {
    return new Headers({ 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '59', 'x-ratelimit-resource': 'core', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600), ...extra });
}
function response(body: unknown = raw, status = 200, extra: Readonly<Record<string, string>> = {}): Response {
    return new Response([204, 304].includes(status) ? null : JSON.stringify(body), { status, headers: { ...Object.fromEntries(quota()), 'content-type': 'application/json', etag: '"fixture"', ...extra } });
}
function control(): ProviderControl & {
    readonly observations: QuotaObservation[];
} {
    const observations: QuotaObservation[] = [];
    return { reserve: vi.fn((): Promise<boolean> => Promise.resolve(true)), observe: vi.fn((value: QuotaObservation): Promise<void> => { observations.push(value); return Promise.resolve(undefined); }), observations };
}
describe('repository URL grammar and projections', () => {
    it.each(['https://github.com/Fixture/Repo', 'https://GITHUB.COM/Fixture/Repo.git/', 'https://github.com/fixture/repo/', 'https://github.com/fixture/repo.GIT'])('normalizes idempotently in both parsers: %s', (value: string) => {
        for (const parse of [repositoryAlias, browserAlias]) {
            expect(parse(value)).toBe(work.alias);
            expect(parse(parse(value))).toBe(work.alias);
        }
    });
    it.each(['', 'http://github.com/a/b', 'HTTPS://github.com/a/b', 'git@github.com:a/b', 'https://user:pass@github.com/a/b', 'https://github.com:443/a/b', 'https://www.github.com/a/b',
        'https://github.com.evil/a/b', 'https://github.com./a/b', 'https://api.github.com/repos/a/b', 'https://github.com/a/b/tree/main', 'https://github.com/a/b?', 'https://github.com/a/b#',
        'https://github.com/a/%62', 'https://github.com/a/b%252f', 'https://github.com/a/../b', 'https://github.com/a/./b', 'https://github.com/a//b', 'https://github.com/a/b//',
        'https://github.com/a/b.git.git', 'https://github.com/a/.git', 'https://github.com/-a/b', 'https://github.com/a-/b', 'https://github.com/a/é', 'https://github.com/a/b\\c',
        ' https://github.com/a/b', 'https://github.com/a/b\n', 'https://github.com/a/b\u0000', 'https://github.com/a/' + 'x'.repeat(101), 'https://github.com/' + 'x'.repeat(40) + '/b'])('rejects ambiguous input in both parsers: %j', (value: string) => {
        expect(() => repositoryAlias(value)).toThrow();
        expect(() => browserAlias(value)).toThrow();
    });
    it('constructs a fixed endpoint, permits only safe canonical redirect forms', () => {
        expect(apiPath(work.alias)).toBe('/repos/fixture/repo');
        expect(safeApiUrl('https://api.github.com/repositories/123').repositoryId).toBe('123');
        expect(safeApiUrl('https://api.github.com/repos/Fixture/Repo').repositoryId).toBeNull();
        for (const url of ['https://api.github.com:443/repos/a/b', 'https://u@api.github.com/repos/a/b', 'https://api.github.com/repos/a/b/', 'https://api.github.com/repos/a/b.git', 'https://api.github.com/repos/a/b?', 'https://api.github.com/repos/a/b/../../a/b',
            'https://api.github.com/repositories/0', 'https://api.github.com/repositories/9007199254740992', 'https://api.github.com/repositories/%31', 'https://api.github.com/repos/a/b/issues', 'https://evil.example.com/repos/a/b', 'http://api.github.com/repos/a/b', 'https://api.github.com/repos/a/b#x'])
            expect(() => safeApiUrl(url)).toThrow();
    });
    it('projects safe fields, accepts public empty/fork/archive and actual zero stars', () => {
        expect(parseRepository({ ...raw, fork: true, archived: true, stargazers_count: 0, temp_clone_token: 'fixture-not-a-real-token' })).toEqual({ repositoryId: '123', canonicalUrl: raw.html_url, fullName: raw.full_name, description: null, language: null, stars: 0, pushedAt: null, fork: true, archived: true });
    });
    it.each([{ id: 0 }, { id: 1.5 }, { id: 9007199254740992 }, { id: '123' }, { private: true }, { visibility: 'private' }, { visibility: undefined }, { owner: { login: 'other' } }, { html_url: 'https://evil.example.com/a/b' },
        { html_url: 'https://github.com/Fixture/Other' }, { full_name: 'Fixture/Repo.git', name: 'Repo.git', html_url: 'https://github.com/Fixture/Repo.git' },
        { stargazers_count: -1 }, { stargazers_count: '0' }, { description: 'x'.repeat(4001) }, { language: undefined }, { pushed_at: '2026-02-30T00:00:00Z' }, { pushed_at: 'yesterday' }, { fork: null }, { archived: undefined }])('rejects malformed typed response %j', (value: Readonly<Record<string, unknown>>) => { expect(() => parseRepository({ ...raw, ...value })).toThrow(); });
    it('accepts a real ISO push timestamp and safe weak ETag', () => {
        expect(parseRepository({ ...raw, pushed_at: '2026-12-15T00:00:00Z' }).pushedAt).toBe('2026-12-15T00:00:00Z');
        expect(safeEtag('W/"123"')).toBe('W/"123"');
        expect(safeEtag('"a"\r\nx-secret: fixture')).toBeNull();
    });
});
describe('provider request, retry and failure boundary', () => {
    it('uses GET, fixed origin, pinned version, manual redirects and no caller credentials', async () => {
        const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(response()));
        expect((await resolveRepository(work, control(), fetcher)).status).toBe('verified');
        const [url, init] = fetcher.mock.calls[0] ?? [];
        expect(url).toBe('https://api.github.com/repos/fixture/repo');
        expect(init?.method).toBe('GET');
        expect(init?.redirect).toBe('manual');
        const headers = new Headers(init?.headers);
        expect(headers.get('x-github-api-version')).toBe('2026-03-10');
        expect(headers.has('authorization')).toBe(false);
        expect(headers.has('apikey')).toBe(false);
    });
    it('follows a checked numeric redirect and corroborates the final ID', async () => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response({}, 301, { location: 'https://api.github.com/repositories/123' })).mockResolvedValueOnce(response());
        expect(await resolveRepository(work, control(), fetcher)).toMatchObject({ status: 'verified', resourcePath: '/repositories/123' });
        expect(fetcher).toHaveBeenCalledTimes(2);
    });
    it('rejects a valid object for a different final repository path', async () => {
        expect((await resolveRepository({ ...work, alias: 'https://github.com/fixture/different' }, control(), () => Promise.resolve(response()))).status).toBe('malformed');
    });
    it('never follows unsafe redirects or loops and caps total attempts', async () => {
        for (const location of ['https://evil.example.com/repos/fixture/repo', 'https://api.github.com/repos/fixture/%72epo', 'https://api.github.com/repos/fixture/repo']) {
            const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(response({}, 301, { location })));
            expect((await resolveRepository(work, control(), fetcher)).status).toBe('malformed');
            expect(fetcher).toHaveBeenCalledTimes(1);
        }
        let calls = 0;
        const fetcher: typeof fetch = () => { calls++; return Promise.resolve(response({}, 301, { location: 'https://api.github.com/repos/fixture/repo' + String(calls) })); };
        expect((await resolveRepository(work, control(), fetcher)).status).toBe('malformed');
        expect(calls).toBe(3);
    });
    it('rejects redirect/body ID mismatch and preserves stable ID across canonical renames', async () => {
        expect((await resolveRepository({ ...work, expectedId: '124' }, control(), () => Promise.resolve(response()))).status).toBe('identity_mismatch');
        const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response({}, 301, { location: 'https://api.github.com/repositories/124' })).mockResolvedValueOnce(response());
        expect((await resolveRepository(work, control(), fetcher)).status).toBe('identity_mismatch');
        const renamed = { ...raw, name: 'Renamed', full_name: 'Other/Renamed', owner: { login: 'Other' }, html_url: 'https://github.com/Other/Renamed' };
        const rename = vi.fn<typeof fetch>().mockResolvedValueOnce(response({}, 301, { location: 'https://api.github.com/repositories/123' })).mockResolvedValueOnce(response(renamed));
        expect((await resolveRepository({ ...work, expectedId: '123' }, control(), rename)).snapshot?.canonicalUrl).toBe(renamed.html_url);
    });
    it('uses 304 only for the same trusted public snapshot, ID, resource and ETag', async () => {
        const cached = { ...work, expectedId: '123', etag: '"fixture"', resourcePath: '/repos/fixture/repo', snapshot: parseRepository(raw) };
        const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(response(null, 304)));
        expect((await resolveRepository(cached, control(), fetcher)).status).toBe('not_modified');
        expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('if-none-match')).toBe('"fixture"');
        expect((await resolveRepository(work, control(), fetcher)).status).toBe('malformed');
        expect((await resolveRepository({ ...cached, resourcePath: '/repositories/123' }, control(), fetcher)).status).toBe('malformed');
    });
    it.each([[404, 'inaccessible'], [403, 'inaccessible'], [429, 'rate_limited'], [500, 'unavailable'], [502, 'unavailable']])('classifies HTTP %s without inventing stars', async (status: number | string, expected: number | string) => {
        const result = await resolveRepository(work, control(), () => Promise.resolve(response({}, Number(status))));
        expect(result.status).toBe(expected);
        expect(result.snapshot).toBeNull();
    });
    it('recognizes private/internal objects and secondary 403 limits', async () => {
        for (const value of [{ ...raw, private: true }, { ...raw, visibility: 'internal' }])
            expect((await resolveRepository(work, control(), () => Promise.resolve(response(value)))).status).toBe('inaccessible');
        const state = control();
        expect((await resolveRepository(work, state, () => Promise.resolve(response({ message: 'secondary rate limit' }, 403)))).status).toBe('rate_limited');
        expect(state.observations[0]?.limited).toBe(true);
    });
    it('stops before network on budget denial, handles network failure and malformed body', async () => {
        const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(response()));
        const state = control();
        expect((await resolveRepository(work, { ...state, reserve: () => Promise.resolve(false) }, fetcher)).status).toBe('rate_limited');
        expect(fetcher).not.toHaveBeenCalled();
        expect((await resolveRepository(work, state, () => { return Promise.reject(new TypeError('fixture transport')); })).status).toBe('unavailable');
        expect(state.observations.at(-1)?.remaining).toBeNull();
        expect((await resolveRepository(work, control(), () => Promise.resolve(new Response('{', { headers: { ...Object.fromEntries(quota()), 'content-type': 'application/json' } })))).status).toBe('malformed');
    });
    it('bounds decoded body size, declared size and stalled body time', async () => {
        await expect(boundedJson(new Response('x'.repeat(262145)), AbortSignal.timeout(100))).rejects.toThrow();
        await expect(boundedJson(new Response('{}', { headers: { 'content-length': '999999' } }), AbortSignal.timeout(100))).rejects.toThrow();
        const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('{')); } });
        await expect(boundedJson(new Response(stream), AbortSignal.timeout(20))).rejects.toThrow();
    });
    it('honors later reset/retry headers and treats malformed quota conservatively', () => {
        const now = Date.now();
        const value = quotaObservation(quota({ 'x-ratelimit-remaining': '0', 'retry-after': '7200' }), 429, now);
        expect(Date.parse(value.retryAt ?? '') - now).toBeGreaterThanOrEqual(7200000);
        expect(quotaObservation(new Headers(), 200, now).remaining).toBeNull();
        expect(quotaObservation(quota({ 'retry-after': 'bad' }), 429, now).retryAt).toBe(new Date(now + 3600000).toISOString());
        const date = new Date(now + 120000).toUTCString();
        expect(Date.parse(quotaObservation(quota({ 'retry-after': date }), 429, now).retryAt ?? '')).toBeGreaterThanOrEqual(now + 119000);
    });
});
it('rejects hostile origins, extra caller evidence, and oversized requests before backend work', async () => {
    const backend: RepositoryBackend = { rpc: vi.fn(() => Promise.resolve(null)) };
    const handler = createRepositoryHandler(backend, 'https://tryit.example');
    const cases: readonly (readonly [
        Readonly<Record<string, unknown>>,
        string,
        number
    ])[] = [[{ url: work.alias }, 'https://evil.example', 403], [{ url: work.alias, repositoryId: '123' }, 'https://tryit.example', 400], [{ url: 'https://evil.example/a/b' }, 'https://tryit.example', 400]];
    for (const [body, origin, expected] of cases) {
        const request = new Request('https://functions.example/repository-metadata', { method: 'POST', headers: { origin, authorization: 'Bearer fixture', 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const result = await handler(request);
        expect(result.status).toBe(expected);
        expect(result.headers.get('cache-control')).toBe('no-store');
    }
    expect(backend.rpc).not.toHaveBeenCalled();
});
it('keeps member JWTs scoped to admission and service credentials scoped to database RPCs', async () => {
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(Response.json('fixture')));
    const backend = createRepositoryBackend({ restUrl: 'https://db.example/rest/v1', serviceKey: 'synthetic-service', allowedOrigin: 'https://tryit.example' }, fetcher);
    await backend.rpc('admit_repository', { input: { url: work.alias } }, 'synthetic-member');
    await backend.rpc('claim_repository', { ticket_id: work.jobId });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer synthetic-member');
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer synthetic-service');
    await expect(backend.rpc('arbitrary_write', {})).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
});
it('accepts an empty 204 from the quota-observation RPC', async () => {
  const backend = createRepositoryBackend({restUrl:'https://db.example/rest/v1',serviceKey:'synthetic-service',allowedOrigin:'https://tryit.example'}, () => Promise.resolve(new Response(null,{status:204})));
  await expect(backend.rpc('observe_repository_quota',{})).resolves.toBeNull();
});
it('applies the whole five-second provider deadline to stalled budget I/O', async () => {
  const fetcher=vi.fn<typeof fetch>(()=>Promise.resolve(response()));
  const state=control();const started=Date.now();
  const result=await resolveRepository(work,{...state,reserve:(signal:AbortSignal):Promise<boolean>=>new Promise<boolean>((_resolve,reject)=>{signal.addEventListener('abort',()=>{reject(new Error('deadline'));},{once:true});})},fetcher);
  expect(result.status).toBe('unavailable');expect(fetcher).not.toHaveBeenCalled();expect(Date.now()-started).toBeGreaterThanOrEqual(4500);expect(Date.now()-started).toBeLessThan(6500);
},7000);
it('rejects malformed request JSON before admission', async () => {
  const backend:RepositoryBackend={rpc:vi.fn(()=>Promise.resolve(null))};
  const handler=createRepositoryHandler(backend,'https://tryit.example');
  const result=await handler(new Request('https://functions.example/repository-metadata',{method:'POST',headers:{origin:'https://tryit.example',authorization:'Bearer fixture','content-type':'application/json'},body:'{'}));
  expect(result.status).toBe(400);expect(backend.rpc).not.toHaveBeenCalled();
});
