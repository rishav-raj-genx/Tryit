import { useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import { AuthBar } from '../auth/AuthBar';
import type { AuthController } from '../auth/controller';

interface PersonalProfileProps { readonly auth: AuthController }

export function PersonalProfile({ auth }: PersonalProfileProps) {
  const state = useSyncExternalStore(auth.subscribe, auth.snapshot);
  return <article className="account-hub">
    <p className="eyebrow">Your space</p>
    <h1>Your profile</h1>
    <p className="profile-note">Your identity, projects and account controls in one place.</p>
    <AuthBar controller={auth}/>
    {state.kind === 'account' && <nav className="profile-shortcuts" aria-label="Profile actions">
      {state.account.status === 'active' && <>
        <Link to={`/u/${state.account.profile.githubId}`}><strong>Public profile</strong><span>See your projects, recognition and GitHub identity.</span></Link>
        <Link to="/submit"><strong>Your projects</strong><span>Continue a draft or manage a published project.</span></Link>
        <Link to="/inbox"><strong>Inbox</strong><span>Read feedback, replies and mentions.</span></Link>
      </>}
      <Link to="/settings"><strong>Account settings</strong><span>Edit your display name, manage sessions or close your account.</span></Link>
      <Link to="/account/actions"><strong>Action notices</strong><span>Read private decisions and request a review.</span></Link>
      <Link to="/help"><strong>Help</strong><span>Get account recovery, privacy and safety support.</span></Link>
    </nav>}
  </article>;
}
