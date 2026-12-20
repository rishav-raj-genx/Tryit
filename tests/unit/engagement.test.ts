import { expect, it, vi } from 'vitest';
import { VoteController } from '../../src/features/engagement/controller';
import { parseEngagement, type Engagement, type EngagementGateway, type VoteInput } from '../../src/features/engagement/contracts';
import { ProjectError } from '../../src/features/projects/contracts';
type MutableGateway = { -readonly [K in keyof EngagementGateway]: EngagementGateway[K] };
const id = '30000000-0000-4000-8000-000000000001';
function summary(on = false, revision = 0): Engagement { return { projectId: id, asOf: '2026-12-15T10:00:00Z', publishedAt: '2026-12-15T01:00:00Z', votes: Number(on), feedbackContributors: 0, ownVote: { on, revision }, clicks: null }; }
function harness() {
  let data = summary();
  const receipts = new Set<string>();
  const inputs: VoteInput[] = [];
  const gateway: MutableGateway = {
    engagement: vi.fn((): Promise<Engagement> => Promise.resolve(data)),
    recordClick: vi.fn((): Promise<boolean> => Promise.resolve(true)),
    setVote: vi.fn((input: VoteInput): Promise<Engagement> => {
      inputs.push(input);
      if (!receipts.has(input.requestId)) {
        if (input.expectedRevision !== data.ownVote?.revision) return Promise.reject(new ProjectError('conflict'));
        receipts.add(input.requestId); data = summary(input.on, data.ownVote.revision + Number(data.ownVote.on !== input.on));
      }
      return Promise.resolve(data);
    }),
  };
  let ids = 0;
  const controller = new VoteController({ projectId: id, member: true, gateway, requestId: () => `40000000-0000-4000-8000-${String(++ids).padStart(12, '0')}` });
  return { gateway, controller, inputs, setData: (value: Engagement): void => { data = value; } };
}
it('queues rapid taps as desired states behind one request and converges to final intent', async () => {
  const h = harness(); await h.controller.refresh();
  const normal = h.gateway.setVote;
  let release: (() => void) | undefined;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  h.gateway.setVote = vi.fn(async (input: VoteInput): Promise<Engagement> => { await waiting; return normal(input, new AbortController().signal); });
  h.controller.toggle(); h.controller.toggle();
  expect(h.controller.snapshot()).toMatchObject({ busy: true, on: false, votes: 0 });
  expect(h.gateway.setVote).toHaveBeenCalledTimes(1);
  release?.();
  await vi.waitFor(() => { expect(h.controller.snapshot()).toMatchObject({ busy: false, on: false, votes: 0 }); });
  expect(h.inputs.map(input => [input.on, input.expectedRevision])).toEqual([[true, 0], [false, 1]]);
});
it('lost response rereads authoritative state then retries the identical receipt', async () => {
  const h = harness(); await h.controller.refresh(); const normal = h.gateway.setVote;
  h.gateway.setVote = vi.fn<EngagementGateway['setVote']>().mockImplementationOnce(async (input: VoteInput): Promise<Engagement> => { await normal(input, new AbortController().signal); throw new ProjectError('unavailable'); }).mockImplementation(normal);
  h.controller.toggle();
  await vi.waitFor(() => { expect(h.controller.snapshot()).toMatchObject({ issue: 'uncertain', on: true, votes: 1 }); });
  h.controller.toggle(); expect(h.gateway.setVote).toHaveBeenCalledTimes(1);
  await h.controller.retry();
  expect(h.inputs).toHaveLength(2); expect(h.inputs[1]).toEqual(h.inputs[0]);
  expect(h.controller.snapshot()).toMatchObject({ issue: 'none', on: true, votes: 1 });
});
it('a retry after another client undoes never recreates old support', async () => {
  const h = harness(); await h.controller.refresh(); const normal = h.gateway.setVote;
  h.gateway.setVote = vi.fn<EngagementGateway['setVote']>().mockImplementationOnce(async (input: VoteInput): Promise<Engagement> => { await normal(input, new AbortController().signal); throw new ProjectError('unavailable'); }).mockImplementation(normal);
  h.controller.toggle(); await vi.waitFor(() => { expect(h.controller.snapshot().issue).toBe('uncertain'); });
  h.setData(summary(false, 2)); await h.controller.retry();
  expect(h.inputs).toHaveLength(2); expect(h.controller.snapshot()).toMatchObject({ on: false, votes: 0, issue: 'none' });
});
it('conflict drops obsolete intent, rereads and requires a deliberate new vote', async () => {
  const h = harness(); await h.controller.refresh(); h.setData(summary(false, 2)); h.controller.toggle();
  await vi.waitFor(() => { expect(h.controller.snapshot()).toMatchObject({ issue: 'conflict', on: false, votes: 0 }); });
  h.controller.toggle(); await vi.waitFor(() => { expect(h.controller.snapshot()).toMatchObject({ issue: 'none', on: true, busy: false }); });
  expect(h.inputs[1]?.expectedRevision).toBe(2);
});
it('network and read failure show unavailable rather than invented zero and can retry', async () => {
  const h = harness(); await h.controller.refresh(); const read = h.gateway.engagement;
  h.gateway.setVote = vi.fn<EngagementGateway['setVote']>().mockRejectedValueOnce(new ProjectError('unavailable')).mockResolvedValue(summary(true, 1));
  h.gateway.engagement = vi.fn<EngagementGateway['engagement']>().mockRejectedValueOnce(new ProjectError('unavailable')).mockImplementation(read);
  h.controller.toggle(); await vi.waitFor(() => { expect(h.controller.snapshot()).toMatchObject({ data: null, votes: null, issue: 'uncertain' }); });
  await h.controller.retry(); expect(h.controller.snapshot()).toMatchObject({ on: true, votes: 1, issue: 'none' });
});
it('revocation cannot leave optimistic support or an enabled private mutation', async () => {
  const h = harness(); await h.controller.refresh(); h.gateway.setVote = vi.fn<EngagementGateway['setVote']>().mockRejectedValue(new ProjectError('denied')); h.gateway.engagement = vi.fn<EngagementGateway['engagement']>().mockRejectedValue(new ProjectError('denied'));
  h.controller.toggle(); await vi.waitFor(() => { expect(h.controller.snapshot()).toMatchObject({ data: null, votes: null, issue: 'denied' }); });
  h.controller.toggle(); expect(h.gateway.setVote).toHaveBeenCalledTimes(1);
});
it('an older focus read cannot overwrite a subsequent vote', async () => {
  const h = harness(); await h.controller.refresh();
  let release: ((data: Engagement) => void) | undefined;
  h.gateway.engagement = vi.fn((): Promise<Engagement> => new Promise(resolve => { release = resolve; }));
  const reading = h.controller.refresh(); h.controller.toggle();
  await vi.waitFor(() => { expect(h.controller.snapshot()).toMatchObject({ busy: false, on: true }); });
  release?.(summary()); await reading; expect(h.controller.snapshot().on).toBe(true);
});
it('strict projection parsing rejects private directories and malformed metrics', () => {
  expect(parseEngagement(summary()).votes).toBe(0);
  for (const value of [{ ...summary(), voters: ['private'] }, { ...summary(), votes: -1 }, { ...summary(), votes: 1.5 }, { ...summary(), ownVote: { on: 'yes', revision: 0 } }, { ...summary(), clicks: { accounts: 1, firstDate: '2026-02-30', lastDate: '2026-02-30', dates: [], moreDates: false } }]) expect(() => parseEngagement(value)).toThrow();
});

it('public and authenticated gateway reads keep credentials and actor state separate', async () => {
  const { createProjectGateway } = await import('../../src/features/projects/gateway');
  const fetcher = vi.fn<typeof fetch>((_input, init) => Promise.resolve(Response.json({ ...summary(), ownVote: new Headers(init?.headers).has('authorization') ? {on:false,revision:0} : null })));
  const gateway = createProjectGateway({ origin:'https://db.example', key:'public-key', token:()=>Promise.resolve('synthetic-session'), browser:{fetch:fetcher} });
  const signal = new AbortController().signal;
  expect((await gateway.engagement(id,signal,false))?.ownVote).toBeNull();
  expect((await gateway.engagement(id,signal,true))?.ownVote?.on).toBe(false);
  expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
  expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer synthetic-session');
  expect(fetcher.mock.calls[0]?.[1]?.cache).toBe('no-store');
});
it('vote and click gateways refuse a missing session before making any request', async () => {
  const { createProjectGateway } = await import('../../src/features/projects/gateway');
  const fetcher=vi.fn<typeof fetch>(); const gateway=createProjectGateway({origin:'https://db.example',key:'public-key',token:()=>Promise.resolve(null),browser:{fetch:fetcher}});
  const signal=new AbortController().signal;
  await expect(gateway.recordClick(id,signal)).rejects.toMatchObject({kind:'denied'});
  await expect(gateway.setVote({projectId:id,requestId:id,on:true,expectedRevision:0},signal)).rejects.toMatchObject({kind:'denied'});
  expect(fetcher).not.toHaveBeenCalled();
});
it('gateway rejects misbound/private public projections and non-boolean click acknowledgements', async () => {
  const { createProjectGateway } = await import('../../src/features/projects/gateway');
  const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(summary())).mockResolvedValueOnce(Response.json({...summary(),projectId:'30000000-0000-4000-8000-000000000002'})).mockResolvedValueOnce(Response.json({recorded:true}));
  const gateway=createProjectGateway({origin:'https://db.example',key:'public-key',token:()=>Promise.resolve('synthetic-session'),browser:{fetch:fetcher}});const signal=new AbortController().signal;
  await expect(gateway.engagement(id,signal,false)).rejects.toThrow();
  await expect(gateway.setVote({projectId:id,requestId:id,on:true,expectedRevision:0},signal)).rejects.toThrow();
  await expect(gateway.recordClick(id,signal)).rejects.toThrow();
});

it('queues a feedback-count invalidation behind a pending vote response',async()=>{
 const h=harness();await h.controller.refresh();let release:(()=>void)|undefined;
 h.gateway.setVote=vi.fn(async():Promise<Engagement>=>{await new Promise<void>(resolve=>{release=resolve;});return summary(true,1);});
 h.gateway.engagement=vi.fn(():Promise<Engagement>=>Promise.resolve({...summary(true,1),feedbackContributors:2}));
 h.controller.toggle();await h.controller.refresh();expect(h.gateway.engagement).not.toHaveBeenCalled();release?.();
 await vi.waitFor(()=>{expect(h.controller.snapshot().data?.feedbackContributors).toBe(2);});expect(h.controller.snapshot()).toMatchObject({on:true,busy:false});
});

it('a definitive pause clears an unaccepted vote instead of treating it as a lost acknowledgement', async () => {
  const h=harness();await h.controller.refresh();const normal=h.gateway.setVote;
  h.gateway.setVote=vi.fn<EngagementGateway['setVote']>().mockRejectedValueOnce(new ProjectError('paused')).mockImplementation(normal);
  h.controller.toggle();
  await vi.waitFor(()=>{expect(h.controller.snapshot()).toMatchObject({issue:'paused',busy:false,on:false,votes:0});});
  await h.controller.retry();
  expect(h.gateway.setVote).toHaveBeenCalledTimes(1);
  h.controller.toggle();
  await vi.waitFor(()=>{expect(h.controller.snapshot()).toMatchObject({issue:'none',busy:false,on:true,votes:1});});
  expect(h.gateway.setVote).toHaveBeenCalledTimes(2);
});
