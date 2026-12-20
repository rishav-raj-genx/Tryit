import { expect, it } from 'vitest';
import { createMediaBackend } from '../../supabase/functions/_shared/media-backend.ts';
import { createRepositoryBackend } from '../../supabase/functions/_shared/repository-handler.ts';
import { createSafetyBackend } from '../../supabase/functions/_shared/safety-handler.ts';

const member = 'synthetic.member.jwt';
const receipt = { receiptId: '81000000-0000-4000-8000-000000000001', receivedAt: '2026-12-15T10:00:00Z' };
const allowedOrigin = 'https://tryit.example';

function gateway(key: string): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    await request.arrayBuffer();
    const authorization = request.headers.get('authorization');
    if (authorization?.startsWith('Bearer sb_secret_')) return Response.json({ code: 'PGRST301' }, { status: 401 });
    if (request.headers.get('apikey') !== key) return Response.json({ code: '42501' }, { status: 403 });
    const path = new URL(request.url).pathname;
    const memberCall = path.endsWith('/reserve_project_image') || path.endsWith('/admit_project_repository');
    const expected = memberCall ? `Bearer ${member}` : key.startsWith('sb_secret_') ? null : `Bearer ${key}`;
    if (authorization !== expected) return Response.json({ code: '42501' }, { status: 403 });
    if (path.endsWith('/submit_safety_report')) return Response.json(receipt);
    if (path.endsWith('/assert_media_writes_open')) return Response.json(true);
    if (path.includes('/object/sign/')) return Response.json({ signedURL: '/object/sign/project-screenshots/synthetic' });
    return Response.json({ scope: memberCall ? 'member' : 'service' });
  };
}

it.each(['sb_secret_fixture', 'synthetic.service.jwt'])('media separates member authority from service operations with %s', async key => {
  const backend = createMediaBackend({ restUrl: 'https://fixture.supabase.co/rest/v1', storageUrl: 'https://fixture.supabase.co/storage/v1', storagePublicUrl: 'https://fixture.supabase.co/storage/v1', serviceKey: key, allowedOrigin }, gateway(key));
  await expect(backend.rpc('reserve_project_image', {}, member)).resolves.toEqual({ scope: 'member' });
  await expect(backend.rpc('reserve_project_image', {}, 'wrong-member')).rejects.toMatchObject({ status: 403 });
  await expect(backend.rpc('claim_project_image', {})).resolves.toEqual({ scope: 'service' });
  const path = '900000000000001/30000000-0000-4000-8000-000000000001/50000000-0000-4000-8000-000000000001/60000000-0000-4000-8000-000000000001/display.jpg';
  await expect(backend.put(path, new Uint8Array([1]))).resolves.toBeUndefined();
  await expect(backend.remove([path])).resolves.toBeUndefined();
  await expect(backend.sign(path)).resolves.toContain('/object/sign/project-screenshots/');
});

it.each(['sb_secret_fixture', 'synthetic.service.jwt'])('repository keeps a member JWT and service-only claims distinct with %s', async key => {
  const backend = createRepositoryBackend({ restUrl: 'https://fixture.supabase.co/rest/v1', serviceKey: key, allowedOrigin }, gateway(key));
  await expect(backend.rpc('admit_project_repository', {}, member)).resolves.toEqual({ scope: 'member' });
  await expect(backend.rpc('admit_project_repository', {}, 'wrong-member')).rejects.toMatchObject({ status: 403 });
  await expect(backend.rpc('claim_repository', {})).resolves.toEqual({ scope: 'service' });
});

it.each(['sb_secret_fixture', 'synthetic.service.jwt'])('safety uses service credentials without treating an opaque key as a JWT: %s', async key => {
  const backend = createSafetyBackend({ restUrl: 'https://fixture.supabase.co/rest/v1', serviceKey: key, allowedOrigin, salt: 'synthetic-local-only-salt-32-characters', sourceHeader: 'x-real-ip' }, gateway(key));
  await expect(backend.submit({ requestId: receipt.receiptId, targetType: 'project', targetId: '30000000-0000-4000-8000-000000000001', category: 'harassment', context: '' }, 'a'.repeat(64))).resolves.toEqual(receipt);
});

it.each([false,{code:'PT503'}])('a closed or malformed media write guard prevents any Storage upload', async (result: unknown) => {
  const paths: string[] = [];
  const fetcher: typeof fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input,init);
    paths.push(new URL(request.url).pathname);
    return Promise.resolve(Response.json(result,{status:typeof result==='object'?503:200}));
  };
  const backend = createMediaBackend({restUrl:'https://fixture.supabase.co/rest/v1',storageUrl:'https://fixture.supabase.co/storage/v1',storagePublicUrl:'https://fixture.supabase.co/storage/v1',serviceKey:'synthetic.service.jwt',allowedOrigin},fetcher);
  const path = '900000000000001/30000000-0000-4000-8000-000000000001/50000000-0000-4000-8000-000000000001/60000000-0000-4000-8000-000000000001/display.jpg';
  await expect(backend.put(path,new Uint8Array([1]))).rejects.toMatchObject({status:503,participationPaused:typeof result==='object'});
  expect(paths).toEqual(['/rest/v1/rpc/assert_media_writes_open']);
});
