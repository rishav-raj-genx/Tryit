import { safeReturnPath, type AuthEnvironment, type AuthGateway, type AuthState } from './contracts';

export class AuthController {
  private state: AuthState;
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private callback: Promise<void> | undefined;
  private busy = false;

  constructor(private readonly gateway: AuthGateway | null, private readonly environment: AuthEnvironment) {
    this.state = gateway ? { kind: 'loading', message: 'Checking your session…' } : { kind: 'unavailable', message: 'Sign-in is unavailable in this environment.' };
  }
  readonly snapshot = (): AuthState => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(state: AuthState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  start(callbackUrl: URL | null): () => void {
    if (!this.gateway) {
      if (callbackUrl) this.environment.replace('/auth/callback');
      return () => undefined;
    }
    const unsubscribe = this.gateway.subscribe(() => { if (!this.busy) void this.refresh(); });
    if (callbackUrl) void this.complete(callbackUrl);
    else void this.refresh();
    return unsubscribe;
  }
  async refresh(): Promise<void> {
    if (!this.gateway) return;
    const revision = ++this.revision;
    try {
      const account = await this.gateway.account();
      if (!account && (this.state.kind === 'error' || (this.state.kind === 'guest' && this.state.message))) return;
      if (revision === this.revision) this.publish(account ? { kind: 'account', account, message: '' } : { kind: 'guest', message: '' });
    } catch {
      if (revision === this.revision) this.publish({ kind: 'error', message: 'Your account could not be verified. Sign out or try GitHub again.' });
    }
  }
  async signIn(path: string): Promise<void> {
    if (!this.gateway || this.busy) return;
    this.busy = true; ++this.revision;
    this.publish({ kind: 'loading', message: 'Opening GitHub…' });
    try {
      this.environment.saveTransaction({ returnPath: safeReturnPath(path), createdAt: this.environment.now() });
      this.environment.navigate(await this.gateway.begin());
    } catch {
      this.environment.saveTransaction(null);
      this.publish({ kind: 'error', message: 'GitHub sign-in could not start. Please try again.' });
    } finally { this.busy = false; }
  }
  complete(url: URL): Promise<void> {
    this.callback ??= this.exchange(url);
    return this.callback;
  }
  private async exchange(url: URL): Promise<void> {
    this.busy = true; ++this.revision;
    // Remove every callback parameter before any network request or UI recovery.
    this.environment.replace('/auth/callback');
    try {
      const transaction = this.environment.transaction();
      this.environment.saveTransaction(null);
      const codes = url.searchParams.getAll('code');
      const age = transaction ? this.environment.now() - transaction.createdAt : Number.POSITIVE_INFINITY;
      if (!this.gateway || !transaction || age < 0 || age > 300_000 || url.searchParams.has('error') || url.hash
        || codes.length !== 1 || !codes[0] || codes[0].length > 4096) {
        throw new Error('Invalid sign-in return.');
      }
      await this.gateway.exchange(codes[0]);
      const account = await this.gateway.account();
      if (!account) throw new Error('Missing account.');
      this.publish({ kind: 'account', account, message: '' });
      this.environment.replace(safeReturnPath(transaction.returnPath));
    } catch {
      if (this.gateway) {
        try { await this.gateway.signOut('local'); }
        catch {
          this.publish({ kind: 'error', message: 'Sign-in failed and sign-out could not be confirmed. Please retry sign-out.' });
          return;
        }
      }
      this.publish({ kind: 'error', message: 'GitHub sign-in was canceled, expired or could not be verified. Please start again.' });
    } finally { this.busy = false; }
  }
  async closeAccount(action: () => Promise<void>): Promise<void> {
    if (!this.gateway || this.busy) return;
    this.busy = true; ++this.revision;
    this.publish({ kind: 'loading', message: 'Closing your account…' });
    let confirmed: boolean;
    try { await action(); confirmed = true; }
    catch { confirmed = false; }
    let cleared: boolean;
    try { await this.gateway.signOut('local'); cleared = true; }
    catch { cleared = false; }
    this.publish({ kind: 'guest', message: confirmed ? (cleared ? 'Your Tryit account is closed.' : 'Your account is closed. Device cleanup could not be confirmed; close this tab.') : 'Closure could not be confirmed. Use Help before assuming your account is closed.' });
    this.busy = false;
  }
  async signOut(): Promise<void> {
    if (!this.gateway || this.busy) return;
    this.busy = true; ++this.revision;
    this.publish({ kind: 'loading', message: 'Signing out…' });
    try {
      this.environment.saveTransaction(null);
      const confirmed = await this.gateway.signOut();
      this.publish({ kind: 'guest', message: confirmed ? 'Signed out.' : 'Signed out on this device. Server sign-out could not be confirmed; retry when connected.' });
    } catch {
      this.publish({ kind: 'error', message: 'Sign-out could not be completed. Please retry.' });
    } finally { this.busy = false; }
  }
}
