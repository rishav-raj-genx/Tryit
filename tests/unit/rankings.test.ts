import { describe, expect, it, vi } from 'vitest';
import { parseBoard, type ProjectBoard, type RankingInput, type RankedProject } from '../../src/features/rankings/contracts';
import { createProjectGateway } from '../../src/features/projects/gateway';
const input: RankingInput = { period: 'week', offset: 0, page: 0 };
const row: RankedProject = { rank: 1, votes: 4, projectId: '30000000-0000-4000-8000-000000000002', title: 'B', tagline: 'Synthetic demo',
  firstPublishedAt: '2026-12-31T18:30:00Z', makerGithubId: '900000000000001', makerGithubUsername: 'fixture-maker', makerDisplayName: 'Fixture maker' };
function board(): ProjectBoard {
  return { scoringVersion: 1, timeZone: 'Asia/Kolkata', asOf: '2027-01-02T00:00:00Z',
    period: { kind: 'week', offset: 0, startsAt: '2026-12-27T18:30:00Z', endsAt: '2027-01-03T18:30:00Z', closed: false, previous: 1, next: null },
    page: 0, nextPage: null, total: 1, winner: row, award: null, projects: [row] };
}
describe('ranking boundary contract', () => {
  it('preserves server ranks and microsecond publication text without recalculating scores', () => {
    const value = { ...row, firstPublishedAt: '2026-12-31T18:29:59.999999Z' };
    expect(parseBoard({ ...board(), projects: [value], winner: value }, input).projects[0]).toEqual(value);
  });
  it('allows empty boards and empty pages without inventing a winner', () => {
    expect(parseBoard({ ...board(), total: 0, projects: [], winner: null }, input).winner).toBeNull();
    const pastPage: RankingInput = { ...input, page: 1 };
    expect(parseBoard({ ...board(), page: 1, projects: [] }, pastPage).projects).toEqual([]);
  });
  it.each([
    { timeZone: 'UTC' }, { scoringVersion: 2 }, { asOf: 'yesterday' }, { total: -1 }, { winner: null }, { winner: { ...row, votes: 99 } }, { nextPage: 1 }, { page: 1 },
    { projects: [{ ...row, votes: 0 }] }, { projects: [{ ...row, rank: 2 }] }, { projects: [{ ...row, projectId: '../settings' }] },
    { projects: [{ ...row, makerGithubUsername: '<script>' }] }, { projects: [{ ...row, votes: 1.5 }] }, { projects: [row, row] },
  ])('rejects inconsistent or unsafe output %j', (change: Readonly<Record<string, unknown>>) => {
    expect(() => parseBoard({ ...board(), ...change }, input)).toThrow();
  });
  it('rejects wrong period, closure state, navigation, window or requested offset', () => {
    for (const change of [{ kind: 'month' }, { closed: true }, { next: -1 }, { previous: 1201 }, { startsAt: '2027-01-03T18:30:00Z' }, { offset: 1 }]) {
      expect(() => parseBoard({ ...board(), period: { ...board().period, ...change } }, input)).toThrow();
    }
  });
  it('discards unexpected private fields from the public projection', () => {
    const parsed = parseBoard({ ...board(), reporter: 'must not render', projects: [{ ...row, voterId: 'must not render' }] }, input);
    expect(JSON.stringify(parsed)).not.toContain('must not render');
  });
  it('uses one no-store public RPC without a client clock, session token or per-row reads', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(board())));
    const token = vi.fn<() => Promise<string | null>>().mockResolvedValue('synthetic');
    const gateway = createProjectGateway({ origin: 'https://db.example', key: 'public-key', token, browser: { fetch: fetcher } });
    expect(await gateway.rankings(input, new AbortController().signal)).toEqual(board());
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(token).not.toHaveBeenCalled();
    const call = fetcher.mock.calls[0];
    if (!call) throw new Error('Missing request');
    expect(call[0]).toBe('https://db.example/rest/v1/rpc/get_project_rankings');
    expect(call[1]?.cache).toBe('no-store');
    expect(call[1]?.body).toBe(JSON.stringify({ input }));
    expect(call[1]?.headers).not.toHaveProperty('Authorization');
  });
  it('surfaces HTTP, network and malformed response failures', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{"code":"22023"}', { status: 400 }))
      .mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(new Response('{"total":0}'));
    const gateway = createProjectGateway({ origin: 'https://db.example', key: 'public-key', token: () => Promise.resolve(null), browser: { fetch: fetcher } });
    for (let attempt = 0; attempt < 3; attempt += 1) await expect(gateway.rankings(input, new AbortController().signal)).rejects.toThrow();
  });
});
