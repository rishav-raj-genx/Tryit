import { useParticipationBlocked } from '../operations/context';
import { useEffect, useRef, useState, useSyncExternalStore, type SyntheticEvent } from 'react';
import { Link } from 'react-router';
import type { AuthController } from '../auth/controller';
import { normalizeDisplayName, validDisplayName, ProfileError, type EditableProfile, type ProfileGateway } from './contracts';

interface NameSettingsProps { readonly auth: AuthController; readonly gateway: ProfileGateway | null }
interface OwnerEditorProps { readonly auth: AuthController; readonly gateway: ProfileGateway; readonly githubId: string }
interface NameFormProps extends OwnerEditorProps { readonly initial: EditableProfile }
type EditorLoad = { readonly kind: 'loading' } | { readonly kind: 'error' } | { readonly kind: 'ready'; readonly value: EditableProfile };
type SaveStatus = 'idle' | 'saving' | 'reloading' | 'conflict' | 'unconfirmed';

function NameForm({ initial, auth, gateway, githubId }: NameFormProps) {
  const participationBlocked = useParticipationBlocked();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial.profile.displayName);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => { operation.current?.abort(); }, []);
  const count = Array.from(normalizeDisplayName(draft)).length;
  const blocked = status !== 'idle';

  async function save(event: SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (blocked) return;
    setMessage(''); setError('');
    if (!validDisplayName(draft)) { setError('Use 1–80 characters, with no control characters.'); return; }
    const request = new AbortController(); operation.current = request;
    setStatus('saving');
    try {
      const result = await gateway.updateName({ displayName: normalizeDisplayName(draft), expectedRevision: saved.revision }, request.signal);
      if (request.signal.aborted) return;
      if (result.profile.githubId !== githubId) throw new ProfileError('denied');
      setSaved(result); setDraft(result.profile.displayName); setStatus('idle'); setMessage('Display name saved.');
      await auth.refresh();
    } catch (failure: unknown) {
      if (request.signal.aborted) return;
      if (failure instanceof ProfileError && failure.kind === 'paused') {
        setStatus('idle'); setError('Public name changes are temporarily paused. Your draft is kept; try again after activity resumes.');
      } else if (failure instanceof ProfileError && failure.kind === 'validation') {
        setStatus('idle'); setError('Use 1–80 characters, with no control characters.');
      } else if (failure instanceof ProfileError && failure.kind === 'conflict') {
        setStatus('conflict'); setError('A newer name was saved elsewhere. Load the latest saved name before editing again.');
      } else {
        setStatus('unconfirmed'); setError('The save could not be confirmed. Load the latest saved name before trying again.');
        if (failure instanceof ProfileError && failure.kind === 'denied') await auth.refresh();
      }
    }
  }
  async function reload(): Promise<void> {
    const request = new AbortController(); operation.current?.abort(); operation.current = request;
    setStatus('reloading'); setError(''); setMessage('');
    try {
      const result = await gateway.ownProfile(request.signal);
      if (request.signal.aborted) return;
      if (result.profile.githubId !== githubId) throw new ProfileError('denied');
      setSaved(result); setDraft(result.profile.displayName); setStatus('idle'); setMessage('Latest saved name loaded.');
    } catch {
      if (!request.signal.aborted) { setStatus('unconfirmed'); setError('The saved name could not be loaded. Please try again.'); }
    }
  }
  return (
    <>
      <dl className="profile-identity">
        <div><dt>GitHub username</dt><dd><a href={`https://github.com/${saved.profile.githubUsername}`} target="_blank" rel="noopener noreferrer">@{saved.profile.githubUsername}</a></dd></div>
        <div><dt>GitHub account ID</dt><dd>{saved.profile.githubId}</dd></div>
      </dl>
      <form className="name-form" onSubmit={(event) => { void save(event); }} aria-busy={status === 'saving' || status === 'reloading'}>
        <div className="field">
          <label htmlFor="display-name">Display name</label>
          <input id="display-name" name="displayName" type="text" autoComplete="nickname" spellCheck={false} maxLength={512}
            value={draft} disabled={blocked} aria-invalid={Boolean(error)} aria-describedby="name-hint name-count name-error"
            onChange={(event) => { setDraft(event.currentTarget.value); setError(''); setMessage(''); }} />
          <p id="name-hint">1–80 characters. Your name does not have to be unique.</p>
          <span id="name-count">{count}/80 characters</span>
        </div>
        <p id="name-error" role={error ? 'alert' : undefined}>{error}</p>
        {message && <p role="status">{message}</p>}
        <div className="auth-actions">
          <button className="button button-primary" disabled={blocked || participationBlocked || normalizeDisplayName(draft) === saved.profile.displayName} type="submit">{status === 'saving' ? 'Saving…' : 'Save display name'}</button>
          <Link className="text-link" to={`/u/${githubId}`}>View public profile</Link>
        </div>
        {(status === 'conflict' || status === 'unconfirmed' || status === 'reloading') && (
          <div className="name-recovery"><p>Loading the saved name will replace your draft.</p><button className="button button-secondary" type="button" disabled={status === 'reloading'} onClick={() => { void reload(); }}>{status === 'reloading' ? 'Loading…' : 'Load latest saved name'}</button></div>
        )}
      </form>
    </>
  );
}
function OwnerEditor({ auth, gateway, githubId }: OwnerEditorProps) {
  const [state, setState] = useState<EditorLoad>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    async function load(): Promise<void> {
      try {
        const result = await gateway.ownProfile(request.signal);
        if (result.profile.githubId !== githubId) throw new ProfileError('denied');
        if (!request.signal.aborted) setState({ kind: 'ready', value: result });
      } catch {
        if (!request.signal.aborted) setState({ kind: 'error' });
      }
    }
    void load(); return () => { request.abort(); };
  }, [gateway, githubId, attempt]);
  if (state.kind === 'loading') return <p role="status">Loading your display name…</p>;
  if (state.kind === 'error') return <><p role="alert">Your display name could not be loaded. Check your sign-in and try again.</p><button className="button button-secondary" onClick={() => { setState({ kind: 'loading' }); setAttempt((value) => value + 1); }}>Try again</button></>;
  return <NameForm initial={state.value} auth={auth} gateway={gateway} githubId={githubId} />;
}
export function NameSettings({ auth, gateway }: NameSettingsProps) {
  const state = useSyncExternalStore(auth.subscribe, auth.snapshot);
  return (
    <section className="profile-page prose">
      <p className="eyebrow">Your profile</p><h2>Edit display name</h2>
      {state.kind === 'account' && state.account.status === 'active' && gateway
        ? <OwnerEditor key={state.account.profile.githubId} auth={auth} gateway={gateway} githubId={state.account.profile.githubId} />
        : <p role="status">{state.kind === 'loading' ? 'Checking your session…' : 'A current active GitHub account is required to edit your display name.'}</p>}
    </section>
  );
}
