import { useLeaveGuard } from '../projects/leave-context';
import { useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router';
import type { AuthController } from './controller';

interface AuthBarProps { readonly controller: AuthController }
export function AuthBar({ controller }: AuthBarProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const location = useLocation();
  const guard=useLeaveGuard();
  const signIn = () => { if(!guard.confirm())return;void controller.signIn(`${location.pathname}${location.search}`); };
  return (
    <section className="auth-bar page-container" aria-label="Your account">
      {state.kind === 'account' ? (
        <>
          {state.account.status === 'active' ? (
            <div className="account-identity">
              <Link className="account-profile" to={`/u/${state.account.profile.githubId}`}>{state.account.profile.displayName}</Link>
              <a href={`https://github.com/${state.account.profile.githubUsername}`} target="_blank" rel="noopener noreferrer">
                @{state.account.profile.githubUsername}
              </a>
              <span>GitHub ID {state.account.profile.githubId}</span>
            </div>
          ) : <p role="status">Your account is {state.account.status}. Participation is unavailable. <Link to="/settings">Privacy and closure</Link> · <Link to="/help">Account help</Link></p>}
          <button className="button button-secondary" onClick={() => { if(guard.confirm())void controller.signOut(); }}>Sign out</button>
        </>
      ) : (
        <>
          <div>
            {state.message && <p role={state.kind === 'error' ? 'alert' : 'status'}>{state.message}</p>}
            {state.kind === 'guest' && !state.message && <p>Sign in to take part.</p>}
          </div>
          <div className="auth-actions">
            <button className="button button-secondary" disabled={state.kind === 'loading' || state.kind === 'unavailable'} onClick={signIn}>Continue with GitHub</button>
            {state.kind === 'error' && <button className="text-link" onClick={() => { if(guard.confirm())void controller.signOut(); }}>Sign out</button>}
          </div>
        </>
      )}
    </section>
  );
}
export function AuthCallback({ controller }: AuthBarProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  return (
    <div className="prose">
      <p className="eyebrow">GitHub sign-in</p>
      <h1>{state.kind === 'loading' ? 'Finishing sign-in…' : 'Sign-in needs another try'}</h1>
      <p>{state.kind === 'loading' ? 'Checking your GitHub account.' : 'Use Continue with GitHub to restart, or keep browsing projects.'}</p>
    </div>
  );
}
