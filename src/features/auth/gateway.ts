import { createOperatingGateway, type OperatingGateway } from '../operations/contracts';
import {createReportGateway,type ReportGateway} from '../reports/gateway';
import { createProjectGateway } from '../projects/gateway';
import type { ProjectGateway } from '../projects/queries';
import { AuthClient, type SupportedStorage } from '@supabase/auth-js';
import { fetchWithDeadline } from '../../lib/request';
import type { Database } from '../../lib/database.types';
import { parseEditableProfile, parsePublicProfile, profileErrorCode, ProfileError, validGithubId, type ProfileGateway } from '../profiles/contracts';
import { parsePrivacy, parseRequests, type AccountGateway } from '../account/contracts';
import { AuthController } from './controller';
import { parseAccount, parseTransaction, type AuthGateway } from './contracts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const transactionKey = 'tryit.oauth.transaction';
const sessionKey = 'tryit.auth';

export function authStorage(local: Storage, tab: Storage): SupportedStorage {
  return {
    getItem: (key: string) => (key.endsWith('-code-verifier') ? tab : local).getItem(key),
    setItem: (key: string, value: string) => {
      if (key.endsWith('-code-verifier')) { tab.setItem(key, value); return; }
      const data: unknown = JSON.parse(value);
      if (!isRecord(data)) throw new Error('Invalid session storage payload.');
      // Provider tokens are unnecessary after Auth has exchanged the callback.
      const sanitized = Object.fromEntries(Object.entries(data).filter(([field]) => field !== 'provider_token' && field !== 'provider_refresh_token'));
      const user: unknown = sanitized['user'];
      if (isRecord(user)) {
        const fields = user;
        sanitized['user'] = { id: fields['id'], aud: fields['aud'], created_at: fields['created_at'],
          app_metadata: { provider: 'github', providers: ['github'] }, user_metadata: {} };
      }
      local.setItem(key, JSON.stringify(sanitized));
    },
    removeItem: (key: string) => { (key.endsWith('-code-verifier') ? tab : local).removeItem(key); },
  };
}
export function createGateway(origin: string, key: string, browser: Window): AuthGateway & ProfileGateway & AccountGateway & {readonly projects:ProjectGateway;readonly reports:ReportGateway;readonly operations:OperatingGateway} {
  const authUrl = new URL(origin);
  if (authUrl.origin !== origin || (origin !== 'http://127.0.0.1:54321' && !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origin))) {
    throw new Error('Invalid Auth configuration.');
  }
  const request: typeof globalThis.fetch = (input, init) => fetchWithDeadline(browser.fetch.bind(browser), input, init);
  const callback = `${browser.location.origin}/auth/callback`;
  const client = new AuthClient({
    fetch: request, url: `${origin}/auth/v1`, headers: { apikey: key },
    flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: true, persistSession: true,
    storageKey: sessionKey, storage: authStorage(browser.localStorage, browser.sessionStorage),
  });
  async function profileRpc(name: 'get_own_profile' | 'update_display_name' | 'get_account_privacy' | 'get_account_requests' | 'submit_account_request' | 'close_own_account' | 'revoke_own_sessions', input: unknown, signal: AbortSignal): Promise<unknown> {
    const { data, error } = await client.getSession();
    if (error || !data.session) throw new ProfileError('denied');
    const response = await request(`${origin}/rest/v1/rpc/${name}`, { method: 'POST', cache: 'no-store', signal,
      headers: { apikey: key, Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const result: unknown = await response.json();
    if (!response.ok) throw profileErrorCode(result);
    return result;
  }
  const projects=createProjectGateway({origin,key,browser,token:async()=>{const{data,error}=await client.getSession();return error?null:data.session?.access_token??null;}});
  return {
    projects,
    operations:createOperatingGateway({origin,key,browser}),
    reports:createReportGateway({origin,key,browser,token:async()=>{const{data,error}=await client.getSession();return error?null:data.session?.access_token??null;}}),
    privacy: async (signal) => parsePrivacy(await profileRpc('get_account_privacy', {}, signal)),
    requests: async (signal) => parseRequests(await profileRpc('get_account_requests', {}, signal)),
    submitRequest: async (input, signal) => {
      const result = await profileRpc('submit_account_request', { input }, signal);
      if (!isRecord(result) || result['id'] !== input.requestId || (result['state'] !== 'open' && result['state'] !== 'reviewed')) throw new Error('Account request not confirmed.');
    },
    close: async (signal) => {
      const result = await profileRpc('close_own_account', { confirmation: 'CLOSE' }, signal);
      if (!isRecord(result) || result['closed'] !== true) throw new Error('Closure not confirmed.');
    },
    publicProfile: async (githubId, signal) => {
      if (!validGithubId(githubId)) return null;
      const response = await request(`${origin}/rest/v1/profiles?select=display_name,github_id,github_username&github_id=eq.${githubId}&limit=1`,
        { headers: { apikey: key }, cache: 'no-store', signal });
      if (!response.ok) throw new ProfileError('unavailable');
      const rows: unknown = await response.json();
      if (!Array.isArray(rows) || rows.length > 1) throw new ProfileError('unavailable');
      if (!rows.length) return null;
      const row: unknown = rows[0];
      if (!isRecord(row)) throw new ProfileError('unavailable');
      const profile = parsePublicProfile({ displayName: row['display_name'], githubId: row['github_id'], githubUsername: row['github_username'] });
      if (profile.githubId !== githubId) throw new ProfileError('unavailable');
      return profile;
    },
    ownProfile: async (signal) => parseEditableProfile(await profileRpc('get_own_profile', {}, signal)),
    updateName: async (input, signal) => parseEditableProfile(await profileRpc('update_display_name', { input }, signal)),
    begin: async () => {
      const { data, error } = await client.signInWithOAuth({ provider: 'github', options: { redirectTo: callback, skipBrowserRedirect: true } });
      if (error || !data.url) throw new Error('Sign-in unavailable.');
      const url = new URL(data.url);
      if (url.origin !== origin || url.pathname !== '/auth/v1/authorize' || url.searchParams.get('provider') !== 'github'
        || url.searchParams.get('redirect_to') !== callback || url.searchParams.get('code_challenge_method')?.toLowerCase() !== 's256') throw new Error('Invalid authorization destination.');
      return url.href;
    },
    exchange: async (code: string) => {
      const { error } = await client.exchangeCodeForSession(code);
      if (error) throw new Error('Sign-in exchange failed.');
    },
    account: async () => {
      const { data, error } = await client.getSession();
      if (error) throw new Error('Session unavailable.');
      if (!data.session) return null;
      const rpc = 'activate_github_account' satisfies keyof Database['public']['Functions'];
      const result = await request(`${origin}/rest/v1/rpc/${rpc}`, { method: 'POST',
        headers: { apikey: key, Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' }, body: '{}' });
      if (!result.ok) throw new Error('Account verification failed.');
      const account: unknown = await result.json();
      return parseAccount(account);
    },
    signOut: async (scope = 'global') => {
      let databaseConfirmed = false;
      try {
        if (scope === 'global') {
          try { databaseConfirmed = await profileRpc('revoke_own_sessions', {}, AbortSignal.timeout(10_000)) === true; }
          catch { databaseConfirmed = false; }
        }
        const { error } = await client.signOut({ scope });
        return scope === 'global' ? databaseConfirmed : error === null;
      } finally {
        try { await client.signOut({ scope: 'local' }); }
        finally {
          browser.localStorage.removeItem(sessionKey);
          browser.sessionStorage.removeItem(`${sessionKey}-code-verifier`);
          browser.sessionStorage.removeItem(transactionKey);
        }
      }
    },
    subscribe: (listener: () => void) => {
      const { data } = client.onAuthStateChange(() => { browser.setTimeout(listener, 0); });
      const storageChanged = (event: StorageEvent): void => { if (event.key === sessionKey) listener(); };
      const visible = (): void => { if (browser.document.visibilityState === 'visible') listener(); };
      browser.addEventListener('storage', storageChanged);
      browser.addEventListener('focus', listener);
      browser.document.addEventListener('visibilitychange', visible);
      return () => {
        data.subscription.unsubscribe(); void client.stopAutoRefresh();
        browser.removeEventListener('storage', storageChanged);
        browser.removeEventListener('focus', listener);
        browser.document.removeEventListener('visibilitychange', visible);
      };
    },
  };
}
interface BrowserServices { readonly auth: AuthController; readonly profiles: ProfileGateway | null; readonly account: AccountGateway | null; readonly projects:ProjectGateway|null;readonly reports:ReportGateway|null;readonly operations:OperatingGateway|null }

export function createBrowserServices(browser: Window): BrowserServices {
  const environment = {
    now: () => Date.now(),
    transaction: () => parseTransaction(browser.sessionStorage.getItem(transactionKey)),
    saveTransaction: (value: ReturnType<typeof parseTransaction>) => {
      if (value) browser.sessionStorage.setItem(transactionKey, JSON.stringify(value));
      else browser.sessionStorage.removeItem(transactionKey);
    },
    navigate: (url: string) => { browser.location.assign(url); },
    replace: (path: string) => { browser.history.replaceState(null, '', path); browser.dispatchEvent(new PopStateEvent('popstate')); },
  };
  const url = import.meta.env.VITE_SUPABASE_URL as unknown;
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as unknown;
  let gateway: (AuthGateway & ProfileGateway & AccountGateway & {readonly projects:ProjectGateway;readonly reports:ReportGateway;readonly operations:OperatingGateway}) | null = null;
  if (typeof url === 'string' && url && typeof key === 'string' && key) {
    try { gateway = createGateway(url, key, browser); }
    catch { gateway = null; }
  }
  const controller = new AuthController(gateway, environment);
  controller.start(browser.location.pathname === '/auth/callback' ? new URL(browser.location.href) : null);
  return { auth: controller, profiles: gateway, account: gateway, projects:gateway?.projects??null,reports:gateway?.reports??null,operations:gateway?.operations??null };
}
