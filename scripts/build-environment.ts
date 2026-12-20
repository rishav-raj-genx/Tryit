import { authOrigin } from './pages-headers.ts';

export interface PublicBuildEnvironment {
  readonly url: string;
  readonly key: string;
}

const fixtureUrl = 'https://abcdefghijklmnopqrst.supabase.co';
const fixtureKey = 'synthetic-public-test-key';

function isPublicKey(key: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
  const parts = key.split('.');
  if (parts.length !== 3 || !parts[1]) return false;
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload === 'object' && payload !== null && 'role' in payload && payload.role === 'anon';
  } catch {
    return false;
  }
}

export function assertBuildEnvironment(mode: string, { url, key }: PublicBuildEnvironment): void {
  if (mode === 'e2e') {
    if (url !== fixtureUrl || key !== fixtureKey) throw new Error('E2E builds require the isolated synthetic configuration.');
    return;
  }
  if (url === fixtureUrl || key === fixtureKey) throw new Error('Synthetic configuration requires explicit e2e mode.');
  if (!url && !key) return;
  if (!url || !key) throw new Error('Set both public Supabase build variables together.');
  if (authOrigin(url) !== url || !isPublicKey(key)) throw new Error('Expected an exact Supabase origin and a public client key.');
}
