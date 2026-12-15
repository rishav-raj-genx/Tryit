import { expect, it } from 'vitest';
import { canonicalProjectUrl, normalizeProjectText, parseProjectFields, parseProjectMutation, projectErrorCode } from '../../src/features/projects/contracts';
const projectId = '30000000-0000-4000-8000-000000000001';
const identity = { projectId, requestId: '40000000-0000-4000-8000-000000000001', expectedRevision: 0 };
const fields = { title: 'Fixture', tagline: 'Try it', description: 'A synthetic project', tags: ['TypeScript', 'c++'], liveUrl: 'https://demo.example.com/', repositoryUrl: 'https://github.com/Fixture/Example.git/' };
it('normalizes bounded drafts and requires complete publication fields', () => {
  expect(parseProjectFields({})).toEqual({ title: '', tagline: '', description: '', tags: [], liveUrl: '', repositoryUrl: '' });
  expect(parseProjectFields(fields, true)).toEqual({ ...fields, tags: ['typescript', 'c++'], liveUrl: 'https://demo.example.com', repositoryUrl: 'https://github.com/fixture/example' });
  for (const key of ['title', 'tagline', 'description', 'liveUrl', 'repositoryUrl']) expect(() => parseProjectFields({ ...fields, [key]: '' }, true)).toThrow();
  expect(normalizeProjectText(' e\u0301\r\ntext ', 20, true)).toBe('é\ntext');
  expect(parseProjectFields({ title: '🚀'.repeat(60), tagline: 'x'.repeat(120), description: 'x'.repeat(4000) }).title).toBe('🚀'.repeat(60));
});
it.each([
  { title: 'x'.repeat(61) }, { tagline: 'x'.repeat(121) }, { description: 'x'.repeat(4001) }, { title: 'a\u0001' }, { description: 'a\u202e' },
  { title: null }, { tags: null }, { tags: [1] }, { tags: [''] }, { tags: ['TS', 'ts'] }, { tags: ['x'.repeat(25)] }, { tags: Array.from({ length: 6 }, (_, index) => String(index)) },
  { tags: ['<b>'] }, { ownerId: projectId }, { repositoryId: '1' }, { visibility: 'visible' },
])('rejects malformed fields %j', (input: unknown) => { expect(() => parseProjectFields(input)).toThrow(); });
it.each([
  'http://demo.example.com', 'https://localhost', 'https://foo.local', 'https://foo.internal', 'https://127.0.0.1', 'https://2130706433', 'https://0x7f000001',
  'https://[::1]', 'https://user:pass@demo.example.com', 'https://demo.example.com:8443', 'https://demo.example.com?token=private', 'https://demo.example.com#x',
  'https://demo.example.com/%2e', 'https://demo.example.com/../x', 'https://demo.example.com/./x', 'https://demo.example.com\\evil', ' https://demo.example.com',
])('rejects unsafe or ambiguous demo %s', (url: string) => { expect(() => canonicalProjectUrl(url, false)).toThrow(); });
it.each([
  'https://github.com/a/b/tree/main', 'https://github.com/a/b?x=1', 'https://github.com/a/b#x', 'https://github.com/a/%62', 'https://github.com/a/../b',
  'https://github.com:443/a/b', 'https://user@github.com/a/b', 'https://evil.example.com/a/b', 'https://github.com/a/.git',
])('rejects malformed repositories %s', (url: string) => { expect(() => canonicalProjectUrl(url, true)).toThrow(); });
it('accepts exact mutation variants and rejects forged authority and missing confirmation', () => {
  expect(parseProjectMutation({ ...identity, action: 'create', fields: {} })).toMatchObject({ action: 'create', fields: { title: '' } });
  expect(parseProjectMutation({ ...identity, action: 'publish', rightsConfirmed: true })).toEqual({ ...identity, action: 'publish', rightsConfirmed: true });
  expect(parseProjectMutation({ ...identity, action: 'delete', confirmation: 'DELETE' })).toEqual({ ...identity, action: 'delete', confirmation: 'DELETE' });
  for (const input of [
    { ...identity, action: 'delete' }, { ...identity, action: 'publish' }, { ...identity, action: 'publish', rightsConfirmed: 'true' },
    { ...identity, action: 'delete', fields: {} }, { ...identity, action: 'save', fields: {}, ownerId: 'forged' },
    { ...identity, action: 'create', fields: {}, expectedRevision: 1 }, { ...identity, action: 'publish', rightsConfirmed: true, expectedRevision: 0.5 },
    { ...identity, action: 'publish', rightsConfirmed: true, projectId: 'unsafe' }, { ...identity, action: 'publish', rightsConfirmed: true, verification: { status: 'verified' } },
  ]) expect(() => parseProjectMutation(input)).toThrow();
});
it('maps database failures without exposing private messages', () => {
  expect(projectErrorCode({ code: '55000', message: 'private' }).kind).toBe('verification');
  expect(projectErrorCode({ code: '23505' }).kind).toBe('duplicate');
  expect(projectErrorCode({ code: '40001' }).kind).toBe('conflict');
  expect(projectErrorCode({ code: '42501' }).kind).toBe('denied');
  expect(projectErrorCode({ code: 'unknown', message: 'private' }).message).not.toContain('private');
});
