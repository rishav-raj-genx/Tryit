import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authOrigin, buildHeaders, resolveHeaders } from '../../scripts/pages-headers.ts';

const template = readFileSync('public/_headers', 'utf8');
describe('Pages security and cache contract', () => {
  it('keeps unconfigured builds same-origin only', () => {
    const headers = resolveHeaders(buildHeaders(template, ''), '/auth/callback');
    expect(headers['content-security-policy']).toContain("connect-src 'self';");
    expect(headers['content-security-policy']).not.toMatch(/unsafe-inline|unsafe-eval|supabase\.co/);
    expect(headers['cache-control']).toBe('no-cache');
  });
  it('allows exact local or hosted Auth origins without broad project wildcards', () => {
    expect(buildHeaders(template, 'https://abcdefghijklmnopqrst.supabase.co')).toContain("img-src 'self' https://abcdefghijklmnopqrst.supabase.co;");
    expect(authOrigin('http://127.0.0.1:54321')).toBe('http://127.0.0.1:54321');
    expect(buildHeaders(template, 'https://abcdefghijklmnopqrst.supabase.co')).toContain("connect-src 'self' https://abcdefghijklmnopqrst.supabase.co;");
  });
  it.each(['https://evil.example', 'http://abcdefghijklmnopqrst.supabase.co', 'https://u:p@abcdefghijklmnopqrst.supabase.co', 'https://abcdefghijklmnopqrst.supabase.co/path', 'https://abcdefghijklmnopqrst.supabase.co?x=1', 'https://abcdefghijklmnopqrst.supabase.co#x', "https://*.supabase.co", 'not a URL'])('rejects unsafe or ambiguous origin %s', (value: string) => {
    expect(() => authOrigin(value)).toThrow();
  });
  it('detaches broad caching before setting immutable fingerprinted assets', () => {
    const headers = resolveHeaders(template, '/assets/index-hash.js');
    expect(headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(resolveHeaders(template, '/THIRD_PARTY_NOTICES.txt')['cache-control']).toBe('no-cache');
  });
});
