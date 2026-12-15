import { expect, it } from 'vitest';
import { normalizeDisplayName, parseEditableProfile, parsePublicProfile, profileErrorCode, validDisplayName, validGithubId } from '../../src/features/profiles/contracts';

it.each([
  [' x ', 'x'], ['e\u0301', 'é'], [' \u00a0\u2003name\tname\ufeff ', 'name name'], ['<b>Fixture</b>', '<b>Fixture</b>'],
])('normalizes %s as plain text', (value: string, expected: string) => { expect(normalizeDisplayName(value)).toBe(expected); });
it.each(['x', 'नमस्ते', 'é', 'a'.repeat(80), '🚀'.repeat(80), '<img src=x onerror=alert(1)>'])('accepts a normalized bounded Unicode name', (value: string) => { expect(validDisplayName(value)).toBe(true); });
it.each(['', ' \t\n', '\u00a0\u2003\ufeff', 'a'.repeat(81), '🚀'.repeat(81), 'name\u0001', 'name\u0085', '\uD800'])('rejects blank, oversized or control-bearing names', (value: string) => { expect(validDisplayName(value)).toBe(false); });
it('preserves exact stable IDs and drops unrequested private response fields', () => {
  expect(validGithubId('900000000000001')).toBe(true); expect(validGithubId('001')).toBe(false); expect(validGithubId('../settings')).toBe(false);
  const profile = { displayName: 'Shared fixture name', githubId: '900000000000001', githubUsername: 'fixture-maker-a' };
  expect(parsePublicProfile({ ...profile, email: 'synthetic-private', role: 'admin' })).toEqual(profile);
  expect(parseEditableProfile({ profile, revision: 2, role: 'admin' })).toEqual({ profile, revision: 2 });
  expect(() => parseEditableProfile({ profile, revision: -1 })).toThrow();
  expect(() => parseEditableProfile({ profile, revision: 1.5 })).toThrow();
  expect(() => parseEditableProfile({ profile, revision: '2' })).toThrow();
});
it('maps machine error codes without exposing provider or database messages', () => {
  expect(profileErrorCode({ code: '40001', message: 'synthetic-private' }).kind).toBe('conflict');
  expect(profileErrorCode({ code: '42501' }).kind).toBe('denied');
  expect(profileErrorCode({ code: '22023' }).kind).toBe('validation');
  expect(profileErrorCode({ code: 'unknown', message: 'synthetic-private' }).message).not.toContain('synthetic-private');
});
