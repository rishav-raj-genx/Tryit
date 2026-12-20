import { useLeaveGuard } from '../projects/leave-context';
import { useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router';
import type { AuthController } from './controller';

interface AuthBarProps { readonly controller: AuthController }
export function AuthFeedback({ controller }: AuthBarProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  if (state.kind === 'account') return state.account.status === 'active' ? null : <section className="auth-feedback page-container" aria-label="Your account"><p role="status">Your account is {state.account.status}. Participation is unavailable. <Link to="/profile">Manage your account</Link> · <Link to="/help">Account help</Link></p></section>;
  if (!state.message) return null;
  return <section className="auth-feedback page-container" aria-label="Your account"><p role={state.kind === 'error' ? 'alert' : 'status'}>{state.message}</p></section>;
}
export function AuthBar({ controller }: AuthBarProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const location = useLocation();
  const guard=useLeaveGuard();
  const returnPath = location.pathname === '/sign-in' ? new URLSearchParams(location.search).get('next') ?? '/' : `${location.pathname}${location.search}`;
  const signIn = () => { if(!guard.confirm())return;void controller.signIn(returnPath); };
  return (
    <section className="auth-bar" aria-label="Your account">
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
export function SignInPage({ controller }: AuthBarProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  return <article className="prose"><h1>Sign in</h1>{state.kind === 'account'
    ? state.account.status === 'active' ? <p>You are signed in with GitHub.</p> : <p>Your account is {state.account.status}. <Link to="/settings">Privacy and closure</Link> · <Link to="/help">Account help</Link></p>
    : <p>Your account opens directly with your trusted GitHub identity.</p>}{state.kind !== 'account' ? <AuthBar controller={controller}/> : <p><Link to="/profile">Go to your profile</Link></p>}<p><Link to="/">Keep exploring projects</Link></p></article>;
}
export function AuthCallback({ controller }: AuthBarProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  return (
    <div className="prose">
      <p className="eyebrow">GitHub sign-in</p>
      <h1>{state.kind === 'loading' ? 'Finishing sign-in…' : 'Sign-in needs another try'}</h1>
      <p>{state.kind === 'loading' ? 'Checking your GitHub account.' : 'Use Continue with GitHub to restart, or keep browsing projects.'}</p>
      {state.kind !== 'account' && <AuthBar controller={controller}/>}
    </div>
  );
}
