import { expect, it } from 'vitest';
import { containsPrivateMaterial } from '../../scripts/artifact-policy.ts';

it('rejects private key/token signatures without exposing matched values', () => {
  expect(containsPrivateMaterial('sb_secret_' + 'a'.repeat(24))).toBe(true);
  expect(containsPrivateMaterial('ghp_' + 'b'.repeat(30))).toBe(true);
  expect(containsPrivateMaterial(['-----BEGIN', 'PRIVATE KEY-----'].join(' '))).toBe(true);
  expect(containsPrivateMaterial('VITE_SUPABASE_PUBLISHABLE_KEY=')).toBe(false);
  expect(containsPrivateMaterial('grant usage on schema public to authenticated;')).toBe(false);
});
