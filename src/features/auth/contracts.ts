export interface PublicProfile {
  readonly displayName: string;
  readonly githubId: string;
  readonly githubUsername: string;
}
export type Account =
  | { readonly status: 'active'; readonly profile: PublicProfile }
  | { readonly status: 'pending' | 'suspended' | 'closed'; readonly githubId?: string };

export interface AuthGateway {
  readonly begin: () => Promise<string>;
  readonly exchange: (code: string) => Promise<void>;
  readonly account: () => Promise<Account | null>;
  readonly signOut: (scope?: 'global' | 'local') => Promise<boolean>;
  readonly subscribe: (listener: () => void) => () => void;
}
export interface AuthTransaction {
  readonly returnPath: string;
  readonly createdAt: number;
}
export interface AuthEnvironment {
  readonly now: () => number;
  readonly transaction: () => AuthTransaction | null;
  readonly saveTransaction: (value: AuthTransaction | null) => void;
  readonly navigate: (url: string) => void;
  readonly replace: (path: string) => void;
}
export type AuthState =
  | { readonly kind: 'loading' | 'guest' | 'unavailable'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'account'; readonly account: Account; readonly message: string };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function parseAccount(value: unknown): Account {
  if (!record(value)) throw new Error('Invalid account response.');
  if (value['status'] === 'pending' || value['status'] === 'suspended' || value['status'] === 'closed') {
    return typeof value['githubId'] === 'string' && /^[1-9][0-9]{0,19}$/.test(value['githubId'])
      ? { status: value['status'], githubId: value['githubId'] } : { status: value['status'] };
  }
  const profile = value['profile'];
  if (value['status'] !== 'active' || !record(profile)
    || typeof profile['displayName'] !== 'string' || !profile['displayName'].trim() || Array.from(profile['displayName']).length > 80
    || typeof profile['githubId'] !== 'string' || !/^[1-9][0-9]{0,19}$/.test(profile['githubId'])
    || typeof profile['githubUsername'] !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(profile['githubUsername'])) {
    throw new Error('Invalid account response.');
  }
  return { status: 'active', profile: { displayName: profile['displayName'], githubId: profile['githubId'], githubUsername: profile['githubUsername'] } };
}
export function safeReturnPath(value: string): string {
  try {
    const origin = 'https://return.invalid';
    if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')
      || Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return '/';
    const url = new URL(value, origin);
    if (url.origin !== origin || url.hash) return '/';
    let path = url.pathname;
    for (let pass = 0; pass < 5; pass += 1) {
      if (path.startsWith('//') || path.includes('\\') || /[?#]/.test(path)
        || Array.from(path).some((character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)) return '/';
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      if (pass === 4) return '/';
      path = decoded;
    }
    if (new URL(path, origin).pathname.startsWith('/auth/')) return '/';
    if ([...url.searchParams.keys()].some((key) => /^(code|error|error_description|access_token|refresh_token|provider_token)$/i.test(key))) return '/';
    return value;
  } catch { return '/'; }
}
export function parseTransaction(value: string | null): AuthTransaction | null {
  if (!value) return null;
  try {
    const candidate: unknown = JSON.parse(value);
    if (!record(candidate) || typeof candidate['returnPath'] !== 'string' || typeof candidate['createdAt'] !== 'number' || !Number.isFinite(candidate['createdAt'])) return null;
    return { returnPath: safeReturnPath(candidate['returnPath']), createdAt: candidate['createdAt'] };
  } catch { return null; }
}
