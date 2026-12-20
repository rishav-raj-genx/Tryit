import { expect, it, vi } from 'vitest';
import { createMediaHandler } from '../../supabase/functions/_shared/media-handler.ts';
import { createMediaBackend, type MediaBackend, type MediaConfiguration } from '../../supabase/functions/_shared/media-backend.ts';
import { MediaError } from '../../supabase/functions/_shared/media-contracts.ts';
import { imageFixture } from '../../scripts/media-fixtures.ts';
const project = '30000000-0000-4000-8000-000000000001';const image = '50000000-0000-4000-8000-000000000001';const nonce = '60000000-0000-4000-8000-000000000001';
const display = `900000000000001/${project}/${image}/${nonce}/display.jpg`;const thumbnail = display.replace('display.jpg', 'thumbnail.jpg');
const config: MediaConfiguration = { restUrl: 'https://fixture.supabase.co/rest/v1', storageUrl: 'https://fixture.supabase.co/storage/v1', storagePublicUrl: 'https://fixture.supabase.co/storage/v1', serviceKey: 'server-only-fixture', allowedOrigin: 'http://127.0.0.1:4173' };
const sample = imageFixture('png');
interface State { ready: boolean; public: boolean; puts: number; failSecondPut: boolean; loseCompletion: boolean; queued: boolean; hideDuringSign: boolean; readonly objects: Set<string> }
function setup(): { readonly state: State; readonly backend: MediaBackend } {
 const state: State = { ready: false, public: false, puts: 0, failSecondPut: false, loseCompletion: false, queued: false, hideDuringSign: false, objects: new Set() };
 return { state, backend: {
  rpc: async (name: string, _input: Readonly<Record<string, unknown>>, token?: string): Promise<unknown> => {
   await Promise.resolve();
   if (name === 'reserve_project_image') { if (token !== 'fixture-owner') throw new MediaError(403);return { imageId: image, status: state.ready ? 'ready' : 'pending', revision: 1 }; }
   if (name === 'claim_project_image') return { displayPath: display, thumbnailPath: thumbnail };
   if (name === 'complete_project_image') { state.ready = true;if (state.loseCompletion) throw new MediaError(503);return { imageId: image, status: 'ready' }; }
   if (name === 'fail_project_image') { if (!state.ready) state.queued = true;return true; }
   if (name === 'claim_image_cleanup') return state.queued ? [{ imageId: image, leaseId: nonce, displayPath: display, thumbnailPath: thumbnail }] : [];
   if (name === 'finish_image_cleanup') { state.queued = false;return true; }
   if (name === 'public_image_target') return state.public && state.ready ? { path: display } : null;
   if (name === 'own_image_target') return token === 'fixture-owner' && state.ready ? { path: display } : null;
   if (name === 'remove_project_image') { if (token !== 'fixture-owner') throw new MediaError(403);state.ready = false;state.queued = true;return true; }
   throw new Error('Unexpected fixture RPC.');
  },
  put: async (path: string): Promise<void> => { await Promise.resolve();state.puts += 1;if (state.failSecondPut && state.puts === 2) throw new MediaError(503);state.objects.add(path); },
  remove: async (paths: readonly string[]): Promise<void> => { await Promise.resolve();for (const path of paths) state.objects.delete(path); },
  sign: async (): Promise<string> => { await Promise.resolve();if (state.hideDuringSign) state.public = false;return 'https://fixture.supabase.co/storage/v1/object/sign/fixture'; },
 } };
}
function upload(): Request {
 const form = new FormData();form.append('metadata', JSON.stringify({ projectId: project, requestId: '40000000-0000-4000-8000-000000000001', expectedRevision: 0, alt: 'Synthetic screenshot' }));form.append('image', new Blob([new Uint8Array(sample.bytes)], { type: sample.mime }), 'fixture.png');
 return new Request('http://127.0.0.1/process-image', { method: 'POST', body: form, headers: { Authorization: 'Bearer fixture-owner' } });
}
it('removes a partially uploaded display variant when thumbnail storage fails', async () => {
 const fixture = setup();fixture.state.failSecondPut = true;const handler = createMediaHandler('process-image', fixture.backend, config);
 const response = await handler(upload());expect(response.status).toBe(503);expect(fixture.state.ready).toBe(false);expect(fixture.state.objects.size).toBe(0);expect(fixture.state.queued).toBe(false);
});
it('reconciles a committed-but-lost completion without deleting ready media or uploading again', async () => {
 const fixture = setup();fixture.state.loseCompletion = true;const handler = createMediaHandler('process-image', fixture.backend, config);
 expect((await handler(upload())).status).toBe(503);expect(fixture.state.ready).toBe(true);expect(fixture.state.objects.size).toBe(2);
 expect((await handler(upload())).status).toBe(200);expect(fixture.state.puts).toBe(2);
});
it('holds the worker semaphore until its owning request finishes', async () => {
 const fixture = setup();let release: (value: unknown) => void = () => { throw new Error('Reservation not started.'); };
 const gate = new Promise<unknown>((resolve) => { release = resolve; });
 const backend: MediaBackend = { ...fixture.backend, rpc: (name: string, input: Readonly<Record<string, unknown>>, token?: string): Promise<unknown> => name === 'reserve_project_image' ? gate : fixture.backend.rpc(name, input, token) };
 const handler = createMediaHandler('process-image', backend, config);const first = handler(upload());
 expect((await handler(upload())).status).toBe(429);expect((await handler(upload())).status).toBe(429);
 release({ imageId: image, status: 'pending', revision: 1 });expect((await first).status).toBe(200);
});
it('signs authorized reads for fixed TTL only, rechecks visibility and denies peers/drafts', async () => {
 const fixture = setup();fixture.state.ready = true;const handler = createMediaHandler('media-access', fixture.backend, config);
 const url = `http://127.0.0.1/media-access?imageId=${image}&variant=display`;
 expect((await handler(new Request(url))).status).toBe(403);expect((await handler(new Request(url, { headers: { Authorization: 'Bearer fixture-peer' } }))).status).toBe(403);
 const own = await handler(new Request(url, { headers: { Authorization: 'Bearer fixture-owner' } }));expect(own.status).toBe(200);expect(await own.json()).toMatchObject({ expiresIn: 60 });expect(own.headers.get('cache-control')).toBe('private, no-store');
 expect((await handler(new Request(url + '&expiresIn=3600'))).status).toBe(400);
 fixture.state.public = true;fixture.state.hideDuringSign = true;expect((await handler(new Request(url))).status).toBe(403);
});
it('rejects unexpected origins, missing authentication and client cleanup requests', async () => {
 const fixture = setup();const handler = createMediaHandler('process-image', fixture.backend, config);
 expect((await handler(new Request('http://127.0.0.1', { method: 'POST', headers: { Origin: 'https://evil.invalid' } }))).status).toBe(403);
 expect((await handler(new Request('http://127.0.0.1', { method: 'POST' }))).status).toBe(403);
 const cleanup = createMediaHandler('cleanup-images', fixture.backend, config);
 expect((await cleanup(new Request('http://127.0.0.1', { method: 'POST', headers: { Authorization: 'Bearer fixture-owner' } }))).status).toBe(403);
});
it('bounds streamed request bytes and times out a stalled upload before any reservation', async () => {
 const fixture = setup();const handler = createMediaHandler('process-image', fixture.backend, config);let cancelled = false;
 interface StreamRequest extends RequestInit { readonly duplex: 'half' }
 const oversize: StreamRequest = { method: 'POST', headers: { Authorization: 'Bearer fixture-owner' }, duplex: 'half', body: new ReadableStream<Uint8Array>({ start: (controller) => { controller.enqueue(new Uint8Array(2_020_001)); }, cancel: () => { cancelled = true; } }) };
 expect((await handler(new Request('http://127.0.0.1', oversize))).status).toBe(400);expect(cancelled).toBe(true);
 vi.useFakeTimers();
 try {
  cancelled = false;const stalled: StreamRequest = { ...oversize, body: new ReadableStream<Uint8Array>({ cancel: () => { cancelled = true; } }) };
  const response = handler(new Request('http://127.0.0.1', stalled));await vi.advanceTimersByTimeAsync(10_001);expect((await response).status).toBe(503);expect(cancelled).toBe(true);
 } finally { vi.useRealTimers(); }
});
it('the HTTP adapter uses server credentials and an unchangeable 60-second expiry', async () => {
 const requests: RequestInit[] = [];
 const fetcher: typeof fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => { requests.push(init ?? {});await Promise.resolve();return Response.json({ signedURL: '/object/sign/project-screenshots/path?token=synthetic' }); };
 const backend = createMediaBackend(config, fetcher);await backend.sign(display);
 expect(requests[0]?.body).toBe('{"expiresIn":60}');expect(new Headers(requests[0]?.headers).get('authorization')).toBe('Bearer server-only-fixture');
 expect(() => createMediaBackend({ ...config, storageUrl: 'http://untrusted.invalid' })).toThrow();
});

it('media preflight admits the public application key header without admitting another origin', async () => {
 const fixture = setup(); const handler = createMediaHandler('media-access', fixture.backend, config);
 const request = (origin: string): Request => new Request('http://127.0.0.1/media-access', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'apikey,authorization' } });
 const response = await handler(request(config.allowedOrigin));
 expect(response.status).toBe(204);
 expect(response.headers.get('access-control-allow-headers')?.split(',')).toContain('apikey');
 expect((await handler(request('https://untrusted.invalid'))).status).toBe(403);
});

it('opaque cleanup service keys use apikey and cannot be replaced by a public key or member token', async () => {
 const fixture = setup(); const serviceKey = 'sb_secret_fixture';
 const handler = createMediaHandler('cleanup-images', fixture.backend, { ...config, serviceKey });
 const call = (headers: Readonly<Record<string, string>>): Promise<Response> => handler(new Request('http://127.0.0.1/cleanup-images', { method: 'POST', headers }));
 expect((await call({ apikey: serviceKey })).status).toBe(200);
 expect((await call({ apikey: 'sb_publishable_fixture' })).status).toBe(403);
 expect((await call({ Authorization: 'Bearer fixture-owner' })).status).toBe(403);
 expect((await call({ Authorization: 'Bearer ' + serviceKey })).status).toBe(403);
});

it('a confirmed maintenance pause returns a bounded reason and preserves already-ready retry acknowledgements', async () => {
 const fixture=setup();
 const backend:MediaBackend={...fixture.backend,rpc:(name:string,input:Readonly<Record<string,unknown>>,token?:string):Promise<unknown>=>name==='claim_project_image'?Promise.reject(new MediaError(503,true)):fixture.backend.rpc(name,input,token)};
 const handler=createMediaHandler('process-image',backend,config);
 const paused=await handler(upload());
 expect(paused.status).toBe(503);
 expect(await paused.json()).toEqual({error:'participation_paused'});
 expect(fixture.state.puts).toBe(0);
 expect(fixture.state.ready).toBe(false);
 fixture.state.ready=true;
 const reconciled=await handler(upload());
 expect(reconciled.status).toBe(200);
 expect(await reconciled.json()).toMatchObject({imageId:image,status:'ready'});
 expect(fixture.state.puts).toBe(0);
});
