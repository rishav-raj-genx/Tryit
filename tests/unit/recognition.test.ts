import { describe, it, expect, vi } from 'vitest';
import { parseAward, parseRecognition, tierName, type MakerRecognition, type RecognitionProgress, type PeriodAward } from '../../src/features/recognition/contracts';
import { parseMakers, type MakerBoard } from '../../src/features/rankings/makers';
import { createProjectGateway } from '../../src/features/projects/gateway';
import type { RankingInput } from '../../src/features/rankings/contracts';
const id = '900000000000001';
const pid = '30000000-0000-4000-8000-000000000001';
const input: RankingInput = { period: 'week', offset: 1, page: 0 };
const award: PeriodAward = { type: 'week', startsAt: '2026-12-27T18:30:00Z', endsAt: '2027-01-03T18:30:00Z', projectId: pid, title: 'Winner', votes: 12, scoredProjects: 5 };
const progress: RecognitionProgress = { days: 60, green: { minimumDays: 60, requiredProjects: 3, votesEach: 15, feedbackEach: 3, requiredSupporters: 40, requiredMonths: 2, projects: 3, supporters: 40, months: 2 },
  gold: { minimumDays: 180, requiredProjects: 5, votesEach: 40, feedbackEach: 8, requiredSupporters: 150, requiredMonths: 4, projects: 0, supporters: 0, months: 0 } };
function recognition(owner = false): MakerRecognition { return { githubId: id, asOf: '2027-01-04T00:00:00Z', tier: 'green', progress: owner ? progress : null, page: 0, totalAwards: 1, nextPage: null, awards: [award] }; }
function board(): MakerBoard {
  return { scoringVersion: 1, timeZone: 'Asia/Kolkata', asOf: '2027-01-04T00:00:00Z', page: 0, total: 1, nextPage: null,
    period: { kind: 'week', offset: 1, startsAt: award.startsAt, endsAt: award.endsAt, closed: true, previous: 2, next: 0 },
    makers: [{ rank: 1, supporters: 15, fiveSupportProjects: 2, firstPublishedAt: '2026-12-28T00:00:00Z', makerGithubId: id, makerGithubUsername: 'fixture-maker', makerDisplayName: 'Maker', tier: 'green',
      projects: [{ projectId: pid, title: 'First', votes: 12 }, { projectId: '30000000-0000-4000-8000-000000000002', title: 'Second', votes: 8 }] }] };
}
describe('recognition boundary and privacy', () => {
  it('retains the authoritative union and selected projects without summing votes', () => { expect(parseMakers(board(), input).makers[0]?.supporters).toBe(15); });
  it('validates shared period metadata and sequential server ranks', () => {
    expect(() => parseMakers({ ...board(), timeZone: 'UTC' }, input)).toThrow();
    expect(() => parseMakers({ ...board(), makers: board().makers.map(maker => ({ ...maker, rank: 2 })) }, input)).toThrow();
  });
  it('rejects a sixth selected project and duplicate selections', () => {
    const maker = board().makers[0]; if (!maker) throw new Error('Missing maker');
    expect(() => parseMakers({ ...board(), makers: [{ ...maker, projects: [...maker.projects, ...maker.projects, ...maker.projects] }] }, input)).toThrow();
    expect(() => parseMakers({ ...board(), makers: [{ ...maker, projects: [maker.projects[0], maker.projects[0]] }] }, input)).toThrow();
  });
  it('preserves badge provenance and exact period; strips unknown fields', () => {
    expect(parseAward({ ...award, reporter: 'private' })).toEqual(award);
    expect(parseRecognition(recognition(), id, 0, false)).toEqual(recognition());
  });
  it.each([{ votes: 9 }, { scoredProjects: 4 }, { projectId: '../settings' }, { type: 'day' }, { endsAt: award.startsAt }])('rejects invalid badge %j', (change: Readonly<Record<string, unknown>>) => { expect(() => parseAward({ ...award, ...change })).toThrow(); });
  it('rejects public progress, mismatched identity, duplicate awards and future awards', () => {
    expect(() => parseRecognition(recognition(true), id, 0, false)).toThrow();
    expect(() => parseRecognition(recognition(), '900000000000002', 0, false)).toThrow();
    expect(() => parseRecognition({ ...recognition(), totalAwards: 2, awards: [award, award] }, id, 0, false)).toThrow();
    expect(() => parseRecognition({ ...recognition(), asOf: '2027-01-02T00:00:00Z' }, id, 0, false)).toThrow();
  });
  it('requires owner progress and exact v1 requirements', () => {
    expect(parseRecognition(recognition(true), id, 0, true)?.progress).toEqual(progress);
    expect(() => parseRecognition(recognition(), id, 0, true)).toThrow();
    expect(() => parseRecognition({ ...recognition(true), progress: { ...progress, gold: { ...progress.gold, requiredSupporters: 100 } } }, id, 0, true)).toThrow();
  });
  it('names every tier in text', () => { expect(['purple', 'green', 'gold'].map(value => { if (value !== 'purple' && value !== 'green' && value !== 'gold') throw new Error('Invalid tier'); return tierName(value); })).toEqual(['Purple · Maker', 'Green · Established', 'Gold · Distinguished']); });
  it('authenticates owner progress only; maker/public recognition remain no-store public reads', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify(board()))).mockResolvedValueOnce(new Response(JSON.stringify(recognition()))).mockResolvedValueOnce(new Response(JSON.stringify(recognition(true))));
    const gateway = createProjectGateway({ origin: 'https://db.example', key: 'public-key', token: () => Promise.resolve('synthetic'), browser: { fetch: fetcher } });
    const signal = new AbortController().signal;
    await gateway.makers(input, signal); await gateway.recognition(id, 0, signal, false); await gateway.recognition(id, 0, signal, true);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[0]?.[1]?.headers).not.toHaveProperty('Authorization'); expect(fetcher.mock.calls[1]?.[1]?.headers).not.toHaveProperty('Authorization'); expect(fetcher.mock.calls[2]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer synthetic' });
    for (const [, options] of fetcher.mock.calls) expect(options?.cache).toBe('no-store');
    expect(fetcher.mock.calls[2]?.[1]?.body).toBe(JSON.stringify({ input: { githubId: id, page: 0 } }));
  });
  it('denies missing owner token without a request', async () => {
    const fetcher = vi.fn<typeof fetch>(); const gateway = createProjectGateway({ origin: 'https://db.example', key: 'public', token: () => Promise.resolve(null), browser: { fetch: fetcher } });
    await expect(gateway.recognition(id, 0, new AbortController().signal, true)).rejects.toMatchObject({ kind: 'denied' }); expect(fetcher).not.toHaveBeenCalled();
  });
});
