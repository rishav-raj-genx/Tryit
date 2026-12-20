import { expect, it, vi } from 'vitest';
import { createOperatingGateway, parseOperatingStatus, type OperatingStatus } from '../../src/features/operations/contracts';
import { projectErrorCode } from '../../src/features/projects/contracts';
import { profileErrorCode } from '../../src/features/profiles/contracts';
import { commentError, errorText } from '../../src/features/comments/contracts';

const open: OperatingStatus = {participationPaused:false,message:'',revision:0,changedAt:'2026-12-16T03:00:00.000001+00:00'};
it('accepts a bounded public operating projection and deliberate pause message', () => {
  expect(parseOperatingStatus(open)).toEqual(open);
  const paused = {...open,participationPaused:true,message:'Synthetic planned maintenance',revision:1};
  expect(parseOperatingStatus(paused)).toEqual(paused);
});
it.each([null,[],{...open,revision:-1},{...open,revision:1.5},{...open,revision:2147483648},{...open,changedAt:'5'},
  {...open,changedAt:'bad'},{...open,message:'Misleading pause reason'},{...open,participationPaused:true},{...open,participationPaused:true,message:' '},
  {...open,participationPaused:true,message:'x'.repeat(161)},{...open,participationPaused:true,message:'Bad\nmessage'},
  {...open,reason:'Synthetic private operator note'},{...open,principal:'private fixture principal'},{...open,providerEmail:'synthetic-private'},
])('rejects malformed, private or misleading operating data', (value: unknown) => {
  expect(() => parseOperatingStatus(value)).toThrow('Service status is unavailable.');
});
it('reads public mode without bearer/session/contact data and with bounded no-store transport', async () => {
  const request = vi.fn<typeof fetch>(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const r = new Request(input,init);
    expect(r.url).toBe('https://abcdefghijklmnopqrst.supabase.co/rest/v1/rpc/get_operating_status');
    expect(r.method).toBe('POST');
    expect(r.headers.get('authorization')).toBeNull();
    expect(r.headers.get('apikey')).toBe('synthetic-public-test-key');
    expect(r.cache).toBe('no-store');
    expect(await r.text()).toBe('{}');
    return Response.json(open);
  });
  const gateway = createOperatingGateway({origin:'https://abcdefghijklmnopqrst.supabase.co',key:'synthetic-public-test-key',browser:{fetch:request}});
  expect(await gateway.status(new AbortController().signal)).toEqual(open);
  expect(request).toHaveBeenCalledOnce();
});
it('refuses failed or non-public mode responses instead of inventing an open state', async () => {
  for (const response of [Response.json({message:'Synthetic private server detail'},{status:503}),Response.json({...open,principal:'synthetic-private'})]) {
    const request: typeof fetch = (): Promise<Response> => Promise.resolve(response);
    const gateway = createOperatingGateway({origin:'https://abcdefghijklmnopqrst.supabase.co',key:'synthetic-public-test-key',browser:{fetch:request}});
    await expect(gateway.status(new AbortController().signal)).rejects.toThrow('Service status is unavailable.');
  }
});
it('distinguishes a confirmed pause from lost acknowledgements and stale repository verification', () => {
  const response = {code:'PT503',message:'Synthetic untrusted private response'};
  for (const error of [projectErrorCode(response),profileErrorCode(response),commentError(response)]) {
    expect(error.kind).toBe('paused');
    expect(error.message).not.toContain('Synthetic untrusted');
  }
  expect(projectErrorCode({code:'55000'}).kind).toBe('verification');
  expect(errorText.paused).toContain('Your draft is kept');
});
