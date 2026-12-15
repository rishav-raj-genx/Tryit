import { useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import type { AuthController } from '../auth/controller';
import type { ProfileGateway } from '../profiles/contracts';
import { NameSettings } from '../profiles/NameSettings';
import type { AccountGateway, AccountPrivacy } from './contracts';

interface AccountSettingsProps { readonly auth: AuthController; readonly profiles: ProfileGateway | null; readonly gateway: AccountGateway | null }
interface ControlsProps { readonly auth: AuthController; readonly gateway: AccountGateway }
function AccountControls({ auth, gateway }: ControlsProps) {
  const [data, setData] = useState<AccountPrivacy | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  async function privacy(): Promise<void> {
    setLoading(true); setError('');
    try { setData(await gateway.privacy(AbortSignal.timeout(10_000))); }
    catch { setData(null); setError('Account data could not be loaded. Check your session and try again.'); }
    finally { setLoading(false); }
  }
  return (
    <>
      <section className="account-section" aria-labelledby="privacy-title">
        <h2 id="privacy-title">Your account data</h2>
        <p>You can view your Tryit account data while your account is restricted.</p>
        <button className="button button-secondary" disabled={loading} onClick={() => { void privacy(); }}>{loading ? 'Loading…' : 'Show my account data'}</button>
        {error && <p role="alert">{error}</p>}
        {data && <dl className="profile-identity">
          <div><dt>Display name</dt><dd>{data.displayName ?? 'Not set'}</dd></div>
          <div><dt>GitHub username</dt><dd>@{data.githubUsername}</dd></div>
          <div><dt>GitHub account ID</dt><dd>{data.githubId}</dd></div>
          <div><dt>Account status</dt><dd>{data.status}</dd></div>
          <div><dt>Your role</dt><dd>{data.role}{data.role==='admin'&&<> · <Link to="/admin/reports">Review reports</Link></>}</dd></div>
          <div><dt>Activated</dt><dd>{data.activatedAt ?? 'Not activated'}</dd></div>
        </dl>}
        <p><Link to="/help">Privacy requests, account review and safety help</Link></p>
      </section>
      <section className="account-section" aria-labelledby="sessions-title">
        <h2 id="sessions-title">Sessions</h2>
        <p>Sign out revokes your Tryit sessions on every device.</p>
        <button className="button button-secondary" onClick={() => { void auth.signOut(); }}>Sign out all devices</button>
      </section>
      <section className="account-section" aria-labelledby="closure-title">
        <h2 id="closure-title">Close your Tryit account</h2>
        <p>Closure removes your Tryit profile, name, account requests, sessions and project text. It hides your screenshots immediately and queues their files for deletion. Existing image links can remain valid for up to 60 seconds. Your private action notices and review notes are deleted. Minimal private closure records, decision/operator audits and project history used to prevent duplicate reposts remain under the documented retention rules. These records are pseudonymous, not anonymous. The closure record prevents automatic reactivation. Closure cannot be undone here.</p>
        {!confirming ? <button className="button button-secondary" onClick={() => { setConfirming(true); }}>Close account</button> : (
          <form onSubmit={(event) => { event.preventDefault(); if (confirmation === 'CLOSE') void auth.closeAccount(() => gateway.close(AbortSignal.timeout(10_000))); }}>
            <div className="field"><label htmlFor="closure-confirmation">Type CLOSE to confirm</label><input id="closure-confirmation" value={confirmation} autoComplete="off" onChange={(event) => { setConfirmation(event.currentTarget.value); }} /></div>
            <div className="auth-actions closure-actions"><button className="button button-primary" disabled={confirmation !== 'CLOSE'} type="submit">Permanently close account</button><button className="button button-secondary" type="button" onClick={() => { setConfirming(false); setConfirmation(''); }}>Cancel closure</button></div>
          </form>
        )}
      </section>
    </>
  );
}
export function AccountSettings({ auth, profiles, gateway }: AccountSettingsProps) {
  const state = useSyncExternalStore(auth.subscribe, auth.snapshot);
  const key = state.kind === 'account' ? (state.account.status === 'active' ? `${state.account.profile.githubId}:${state.account.status}` : `${state.account.githubId ?? state.account.status}:${state.account.status}`) : state.kind;
  return (
    <div className="profile-page prose"><h1>Account settings</h1>
      <NameSettings auth={auth} gateway={profiles} />
      {state.kind === 'account' && gateway && <AccountControls key={key} auth={auth} gateway={gateway} />}
      <p><Link to="/help">Account recovery and help</Link> · <Link to="/account/actions">Action notices and review</Link> · <Link to="/privacy">Privacy and retention periods</Link></p>
    </div>
  );
}
