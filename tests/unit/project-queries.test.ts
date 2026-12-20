import { describe, expect, it } from 'vitest';
import { parseCursor, parseListed, parseOwned, parsePage } from '../../src/features/projects/queries';
import { feedDestination, recallFeed, rememberFeed } from '../../src/features/projects/navigation';
const id = '30000000-0000-4000-8000-000000000001';
const fields = { title: 'Fixture', tagline: 'Try it', description: 'Text <script> remains text', tags: ['TS'], liveUrl: 'https://demo.example.com/', repositoryUrl: 'https://github.com/fixture/repo' };
const project = { ...fields, projectId: id, firstPublishedAt: '2026-12-15T01:00:00.123456+00:00', makerGithubId: '900000000000001', makerGithubUsername: 'fixture-maker', makerDisplayName: 'Maker', images: [] };
describe('untrusted project projections and return navigation', () => {
  it('retains microsecond keyset precision without Date conversion', () => { expect(parseCursor({ id, publishedAt: project.firstPublishedAt })?.publishedAt).toBe(project.firstPublishedAt); });
  it.each([{}, { id, publishedAt: 'yesterday' }, { id: 'bad', publishedAt: project.firstPublishedAt }])('rejects malformed cursor %j', (value: unknown) => { expect(() => parseCursor(value)).toThrow(); });
  it('strips private fields from public and owner projections', () => {
    expect(parseListed({ ...project, ownerId: 'private', requestId: 'private' })).not.toHaveProperty('ownerId');
    expect(parseOwned({ ...fields, projectId: id, state: 'draft', visibility: 'hidden', revision: 3, firstPublishedAt: null, ownerId: 'private' })).not.toHaveProperty('ownerId');
  });
  it('rejects unsafe links from a compromised response', () => { expect(() => parseListed({ ...project, liveUrl: 'javascript:alert(1)' })).toThrow(); });
  it('rejects duplicate project rows and image slots', () => {
    expect(() => parsePage({ projects: [project, project], snapshot: null, nextCursor: null })).toThrow();
    const image = { imageId: id, projectId: id, position: 1, alt: 'Screen', displayWidth: 100, displayHeight: 100, thumbnailWidth: 100, thumbnailHeight: 100 };
    expect(() => parseListed({ ...project, images: [image, image] })).toThrow();
  });
  it('orders validated screenshots by slot and rejects fabricated dimensions', () => {
    const first = { imageId: id, projectId: id, position: 1, alt: 'First', displayWidth: 100, displayHeight: 100, thumbnailWidth: 100, thumbnailHeight: 100 };
    const second = { ...first, imageId: '30000000-0000-4000-8000-000000000002', position: 2, alt: 'Second' };
    expect(parseListed({ ...project, images: [second, first] }).images.map(image => image.alt)).toEqual(['First', 'Second']);
    expect(() => parseListed({ ...project, images: [{ ...first, displayWidth: 0 }] })).toThrow();
  });
  it.each(['https://evil.example/', '//evil.example', '/settings', '/?q=a#fragment'])('rejects untrusted return path %s', (fromFeed: string) => { expect(feedDestination({ fromFeed })).toBe('/'); });
  it('preserves only bounded public navigation metadata', () => {
    const value = { pages: 2, snapshot: { id, publishedAt: project.firstPublishedAt }, scroll: 1500, focus: `project-${id}` };
    rememberFeed('/?q=fixture&tag=ts', value);
    expect(recallFeed('/?q=fixture&tag=ts')).toEqual(value);
    expect(feedDestination({ fromFeed: '/u/900000000000001?q=fixture' })).toBe('/u/900000000000001?q=fixture');
  });
});

it('accepts additive cached stars, keeps zero distinct from unavailable and rejects unsafe summaries', () => {
 const summary = {stars: 0, canonicalUrl: 'https://github.com/fixture/repo', checkedAt: '2026-12-16T00:00:00Z', stale: false};
 expect(parseListed({...project, repositorySummary:summary}).repositorySummary?.stars).toBe(0);
 expect(parseListed(project).repositorySummary).toBeNull();
 expect(() => parseListed({...project, repositorySummary:{...summary, stars:-1}})).toThrow();
 expect(() => parseListed({...project, repositorySummary:{...summary, canonicalUrl:'https://evil.example/repo'}})).toThrow();
 expect(() => parseListed({...project, repositoryUrl:'', repositorySummary:summary})).toThrow();
});
