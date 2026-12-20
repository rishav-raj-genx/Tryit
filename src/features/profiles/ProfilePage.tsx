import { lazy, Suspense } from 'react';
const ProfileRecognition = lazy(() => import('../recognition/ProfileRecognition'));
import { ProjectList } from '../projects/ProjectList';
import type { ProjectGateway } from '../projects/queries';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link, useParams } from 'react-router';
import type { AuthController } from '../auth/controller';
import type { PublicProfile } from '../auth/contracts';
import { validGithubId, type ProfileGateway } from './contracts';

interface ProfilePageProps { readonly auth: AuthController; readonly gateway: ProfileGateway | null;readonly projects:ProjectGateway|null }
interface ProfileReaderProps { readonly githubId: string; readonly gateway: ProfileGateway; readonly isOwner: boolean; readonly auth: AuthController; readonly projects: ProjectGateway | null }
type ProfileLoad = { readonly kind: 'loading' } | { readonly kind: 'error' } | { readonly kind: 'missing' } | { readonly kind: 'ready'; readonly profile: PublicProfile };

function ProfileReader({ githubId, gateway, isOwner, auth, projects }: ProfileReaderProps) {
  const [state, setState] = useState<ProfileLoad>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    async function load(): Promise<void> {
      try {
        const profile = await gateway.publicProfile(githubId, request.signal);
        if (!request.signal.aborted) setState(profile ? { kind: 'ready', profile } : { kind: 'missing' });
      } catch {
        if (!request.signal.aborted) setState({ kind: 'error' });
      }
    }
    const refresh = (): void => { setState({ kind: 'loading' }); setAttempt((value) => value + 1); };
    const visible = (): void => { if (document.visibilityState === 'visible') refresh(); };
    const storageChanged = (event: StorageEvent): void => { if (event.key === 'tryit.auth') refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('storage', storageChanged);
    void load();
    return () => { request.abort(); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); window.removeEventListener('storage', storageChanged); };
  }, [gateway, githubId, attempt]);

  if (state.kind === 'loading') return <p role="status">Loading profile…</p>;
  if (state.kind === 'missing') return <div className="prose"><h1>Profile not found</h1><p>This profile is unavailable.</p><Link to="/">Browse projects</Link></div>;
  if (state.kind === 'error') return <div className="prose"><h1>Profile unavailable</h1><p role="alert">The profile could not be loaded.</p><button className="button button-secondary" onClick={() => { setState({ kind: 'loading' }); setAttempt((value) => value + 1); }}>Try again</button></div>;
  return (
    <article className="profile-page prose">
      <p className="eyebrow">Maker profile</p>
      <h1>{state.profile.displayName}</h1>
      <dl className="profile-identity">
        <div><dt>GitHub username</dt><dd><a href={`https://github.com/${state.profile.githubUsername}`} target="_blank" rel="noopener noreferrer">@{state.profile.githubUsername}</a></dd></div>
        <div><dt>GitHub account ID</dt><dd>{state.profile.githubId}</dd></div>
      </dl>
      <p className="profile-note">Display names can be shared. The GitHub account ID identifies this maker.</p>
      {isOwner && <Link className="button button-secondary" to="/settings">Edit display name</Link>}
      <Suspense fallback={<p role="status">Loading recognition…</p>}><ProfileRecognition githubId={githubId} isOwner={isOwner} gateway={projects} auth={auth}/></Suspense>
    </article>
  );
}
export function ProfilePage({ auth, gateway, projects }: ProfilePageProps) {
  const { githubId = '' } = useParams();
  const state = useSyncExternalStore(auth.subscribe, auth.snapshot);
  if (!validGithubId(githubId)) return <div className="prose"><h1>Profile not found</h1><Link to="/">Browse projects</Link></div>;
  if (!gateway) return <div className="prose"><h1>Profile unavailable</h1><p>Profiles are unavailable in this environment.</p><Link to="/">Browse projects</Link></div>;
  const isOwner = state.kind === 'account' && state.account.status === 'active' && state.account.profile.githubId === githubId;
  return <><ProfileReader key={githubId} githubId={githubId} gateway={gateway} isOwner={isOwner} auth={auth} projects={projects}/><section aria-label="Maker projects"><h2>Projects by this maker</h2><ProjectList key={githubId} maker={githubId} gateway={projects} auth={auth}/></section></>;
}
