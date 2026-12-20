import { expect, it } from 'vitest';
import { assertBuildEnvironment, type PublicBuildEnvironment } from '../../scripts/build-environment';

const url = 'https://zyxwvutsrqponmlkjihg.supabase.co';
const key = 'sb_publishable_synthetic';
const legacy = (role: string): string => `header.${Buffer.from(JSON.stringify({role})).toString('base64url')}.signature`;

it('allows an unconfigured shell and public keys without treating them as provider proof', () => {
  expect(() => { assertBuildEnvironment('production', {url:'',key:''}); }).not.toThrow();
  expect(() => { assertBuildEnvironment('production', {url,key}); }).not.toThrow();
  expect(() => { assertBuildEnvironment('production', {url,key:legacy('anon')}); }).not.toThrow();
});
it.each(['sb_secret_synthetic', legacy('service_role'), legacy('authenticated'), 'header.invalid.signature', 'unknown'])('rejects non-public credentials without disclosing them', (value: string) => {
  expect(() => { assertBuildEnvironment('production', {url,key:value}); }).toThrow('Expected an exact Supabase origin and a public client key.');
});
it.each([{url,key:''},{url:'',key},{url:url+'/',key},{url:'https://outside.invalid',key}])('rejects incomplete or ambiguous public configuration', (value: PublicBuildEnvironment) => {
  expect(() => { assertBuildEnvironment('production', value); }).toThrow();
});
it('requires explicit fixture mode and refuses a real backend in fixture mode', () => {
  const fixture = {url:'https://abcdefghijklmnopqrst.supabase.co',key:'synthetic-public-test-key'};
  for (const mode of ['production','development','staging']) expect(() => { assertBuildEnvironment(mode,fixture); }).toThrow('Synthetic configuration');
  expect(() => { assertBuildEnvironment('e2e',fixture); }).not.toThrow();
  expect(() => { assertBuildEnvironment('e2e',{url,key}); }).toThrow('E2E builds require');
});
