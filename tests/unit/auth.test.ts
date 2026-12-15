import { describe, expect, it, vi } from 'vitest';
import { AuthController } from '../../src/features/auth/controller';
import { parseAccount, parseTransaction, safeReturnPath, type Account, type AuthEnvironment, type AuthGateway, type AuthTransaction } from '../../src/features/auth/contracts';
import { authStorage } from '../../src/features/auth/gateway';

const active: Account = { status: 'active', profile: { displayName: 'Shared fixture', githubId: '900000000000001', githubUsername: 'fixture-maker-a' } };
function fixture() {
  let transaction: AuthTransaction | null = { returnPath: '/?q=Orbit', createdAt: 1000 };
  const environment: AuthEnvironment = {
    now: () => 2000, transaction: () => transaction,
    saveTransaction: (value: AuthTransaction | null) => { transaction = value; },
    navigate: vi.fn(), replace: vi.fn(),
  };
  const gateway = {
    begin: vi.fn<() => Promise<string>>().mockResolvedValue('https://auth.invalid/authorize'),
    exchange: vi.fn<(code: string) => Promise<void>>().mockResolvedValue(undefined),
    account: vi.fn<() => Promise<Account | null>>().mockResolvedValue(active),
    signOut: vi.fn<(scope?: 'global' | 'local') => Promise<boolean>>().mockResolvedValue(true),
    subscribe: vi.fn<(listener: () => void) => () => void>().mockReturnValue(() => undefined),
  } satisfies AuthGateway;
  return { environment, gateway, controller: new AuthController(gateway, environment) };
}

describe('safe task returns', () => {
  it.each(['//outside.invalid', 'https://outside.invalid', '/\\outside.invalid', '/%2f%2foutside.invalid', '/%252f%252foutside.invalid', '/%0aoutside', '/auth/callback', '/auth/../auth/callback', '/?code=synthetic', '/#access_token=synthetic', '/%zz'])('rejects %s', (value: string) => {
    expect(safeReturnPath(value)).toBe('/');
  });
  it.each(['/', '/?q=Orbit', '/?q=Hello%20world', '/about', '/settings'])('preserves %s', (value: string) => {
    expect(safeReturnPath(value)).toBe(value);
  });
  it('treats corrupted transaction storage as a failed return', () => {
    expect(parseTransaction('{')).toBeNull(); expect(parseTransaction('{"createdAt":"bad"}')).toBeNull();
  });
});
it('projects only bounded trusted public fields from a response containing private fields', () => {
  expect(parseAccount({ ...active, email: 'synthetic-private', role: 'admin', profile: { ...active.profile, email: 'synthetic-private' } })).toEqual(active);
  expect(() => parseAccount({ status: 'active', profile: { displayName: 'x', githubId: 'forged', githubUsername: 'fixture' } })).toThrow();
  expect(parseAccount({ status: 'suspended', profile: active.profile })).toEqual({ status: 'suspended' });
});
it('activates and resumes the original task, clearing the callback before exchange', async () => {
  const { controller, environment, gateway } = fixture();
  await controller.complete(new URL('https://tryit.invalid/auth/callback?code=synthetic-code'));
  expect(environment.replace).toHaveBeenNthCalledWith(1, '/auth/callback');
  expect(environment.replace).toHaveBeenLastCalledWith('/?q=Orbit');
  expect(gateway.exchange).toHaveBeenCalledOnce(); expect(environment.transaction()).toBeNull();
  expect(controller.snapshot()).toEqual({ kind: 'account', account: active, message: '' });
});
it('duplicate effects share exactly one exchange and one activation', async () => {
  const { controller, gateway } = fixture();
  const url = new URL('https://tryit.invalid/auth/callback?code=synthetic-code');
  await Promise.all([controller.complete(url), controller.complete(url)]);
  expect(gateway.exchange).toHaveBeenCalledOnce(); expect(gateway.account).toHaveBeenCalledOnce();
});
it.each(['?error=access_denied&error_description=private-detail', '?code=a&code=b', '', '#access_token=synthetic'])('denies malformed/canceled return %s without exchanging', async (suffix: string) => {
  const { controller, gateway } = fixture();
  await controller.complete(new URL(`https://tryit.invalid/auth/callback${suffix}`));
  expect(gateway.exchange).not.toHaveBeenCalled(); expect(gateway.signOut).toHaveBeenCalledOnce();
  expect(controller.snapshot().kind).toBe('error'); expect(JSON.stringify(controller.snapshot())).not.toContain('private-detail');
});
it('expired and replayed returns cannot activate', async () => {
  const { controller, gateway, environment } = fixture();
  environment.saveTransaction({ returnPath: '/', createdAt: -400_000 });
  await controller.complete(new URL('https://tryit.invalid/auth/callback?code=synthetic-code'));
  expect(gateway.exchange).not.toHaveBeenCalled();
  const replay = new AuthController(gateway, environment);
  await replay.complete(new URL('https://tryit.invalid/auth/callback?code=synthetic-code'));
  expect(gateway.account).not.toHaveBeenCalled();
});
it('wrong verifier or rejected/expired code clears private state with a generic retry', async () => {
  const { controller, gateway } = fixture();
  gateway.exchange.mockRejectedValue(new Error('private-detail'));
  await controller.complete(new URL('https://tryit.invalid/auth/callback?code=synthetic-code'));
  expect(gateway.account).not.toHaveBeenCalled(); expect(gateway.signOut).toHaveBeenCalledOnce();
  expect(JSON.stringify(controller.snapshot())).not.toContain('private-detail'); expect(controller.snapshot().kind).toBe('error');
});
it('unexpected provider, forged or conflicting mapping fails without publishing a profile', async () => {
  const { controller, gateway } = fixture(); gateway.account.mockRejectedValue(new Error('private-detail'));
  await controller.complete(new URL('https://tryit.invalid/auth/callback?code=synthetic-code'));
  expect(gateway.signOut).toHaveBeenCalledOnce(); expect(controller.snapshot().kind).toBe('error');
});
it('restricted accounts never become active on return', async () => {
  const { controller, gateway } = fixture(); gateway.account.mockResolvedValue({ status: 'pending' });
  await controller.complete(new URL('https://tryit.invalid/auth/callback?code=synthetic-code'));
  expect(controller.snapshot()).toEqual({ kind: 'account', account: { status: 'pending' }, message: '' });
});
it('refresh applies the current server account state and handles session expiry', async () => {
  const { controller, gateway } = fixture(); await controller.refresh();
  gateway.account.mockResolvedValue({ status: 'suspended' }); await controller.refresh();
  expect(controller.snapshot()).toEqual({ kind: 'account', account: { status: 'suspended' }, message: '' });
  gateway.account.mockResolvedValue(null); await controller.refresh(); expect(controller.snapshot().kind).toBe('guest');
});
it('late refresh cannot repopulate private profile state after sign-out', async () => {
  const { controller, gateway } = fixture();
  let resolve: ((value: Account) => void) | undefined;
  gateway.account.mockImplementation(() => new Promise((done) => { resolve = done; }));
  const pending = controller.refresh(); await controller.signOut(); resolve?.(active); await pending;
  expect(controller.snapshot()).toEqual({ kind: 'guest', message: 'Signed out.' });
});
it('failed global revocation reports its limit while clearing private state', async () => {
  const { controller, gateway } = fixture(); await controller.refresh(); gateway.signOut.mockResolvedValue(false);
  await controller.signOut(); expect(controller.snapshot().kind).toBe('guest');
  expect(JSON.stringify(controller.snapshot())).toContain('could not be confirmed');
});
it('sign-in saves a safe per-tab return and handles provider startup failure', async () => {
  const { controller, gateway, environment } = fixture(); await controller.signIn('//outside.invalid');
  expect(environment.transaction()?.returnPath).toBe('/'); expect(environment.navigate).toHaveBeenCalledOnce();
  gateway.begin.mockRejectedValue(new Error('private-detail')); await controller.signIn('/about');
  expect(environment.transaction()).toBeNull(); expect(controller.snapshot().kind).toBe('error');
});
class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
}
it('duplicate tabs cannot overwrite each other’s PKCE verifier; session storage excludes provider tokens/contact data', async () => {
  const shared = new MemoryStorage(); const one = authStorage(shared, new MemoryStorage()); const two = authStorage(shared, new MemoryStorage());
  await one.setItem('tryit.auth-code-verifier', 'synthetic-one'); await two.setItem('tryit.auth-code-verifier', 'synthetic-two');
  expect(await one.getItem('tryit.auth-code-verifier')).toBe('synthetic-one'); expect(await two.getItem('tryit.auth-code-verifier')).toBe('synthetic-two');
  await one.setItem('tryit.auth', JSON.stringify({ access_token: 'synthetic-session', provider_token: 'synthetic-provider', provider_refresh_token: 'synthetic-provider-refresh', user: { id: 'fixture', email: 'synthetic-contact', user_metadata: { email: 'synthetic-contact' } } }));
  expect(shared.getItem('tryit.auth')).not.toContain('synthetic-provider'); expect(shared.getItem('tryit.auth')).not.toContain('synthetic-contact');
});

it('confirmed account closure clears private state and cannot be replaced by a late refresh', async () => {
  const {controller,gateway}=fixture();
  let resolve: ((value: Account) => void) | undefined;
  gateway.account.mockImplementation(()=>new Promise((done)=>{resolve=done;}));
  const pending=controller.refresh();
  await controller.closeAccount(()=>Promise.resolve());resolve?.(active);await pending;
  expect(controller.snapshot()).toEqual({kind:'guest',message:'Your Tryit account is closed.'});
  expect(gateway.signOut).toHaveBeenCalledWith('local');
});
it('an unconfirmed closure never claims success and still clears projected account data', async () => {
  const {controller,gateway}=fixture();await controller.refresh();
  await controller.closeAccount(()=>Promise.reject(new Error('synthetic-private')));
  expect(controller.snapshot().kind).toBe('guest');expect(JSON.stringify(controller.snapshot())).toContain('could not be confirmed');
  expect(JSON.stringify(controller.snapshot())).not.toContain('synthetic-private');expect(gateway.signOut).toHaveBeenCalledWith('local');
});
