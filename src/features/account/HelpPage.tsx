import { useRef, useState, useSyncExternalStore, type SyntheticEvent } from 'react';
import { Link } from 'react-router';
import type { AuthController } from '../auth/controller';
import type { AccountGateway, AccountRequest, AccountRequestInput, RequestCategory } from './contracts';

interface HelpProps { readonly auth: AuthController; readonly gateway: AccountGateway | null }
interface RequestFormProps { readonly gateway: AccountGateway }
function AccountRequestForm({ gateway }: RequestFormProps) {
  const [category, setCategory] = useState<RequestCategory>('account_review');
  const [note, setNote] = useState('');
  const [requests, setRequests] = useState<readonly AccountRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const pending = useRef<AccountRequestInput | null>(null);
  async function submit(event: SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault(); if (busy) return;
    if (!note.trim() || Array.from(note.trim()).length > 1000) { setError('Write a note of 1–1000 characters.'); return; }
    const previous = pending.current;
    const input: AccountRequestInput = previous?.category === category && previous.note === note.trim() ? previous : { requestId: crypto.randomUUID(), category, note: note.trim() };
    pending.current = input; setBusy(true); setError(''); setMessage('');
    try {
      await gateway.submitRequest(input, AbortSignal.timeout(10_000));
      setRequests(await gateway.requests(AbortSignal.timeout(10_000))); setMessage('Account request recorded. Check its status here.');
    } catch { setError('The request could not be confirmed. Retry with the same note, or check existing requests.'); }
    finally { setBusy(false); }
  }
  async function refresh(): Promise<void> {
    setBusy(true); setError('');
    try { const result = await gateway.requests(AbortSignal.timeout(10_000)); setRequests(result); setMessage(result.length ? 'Recent account requests loaded.' : 'No account requests yet.'); }
    catch { setError('Requests could not be loaded. Please try again.'); }
    finally { setBusy(false); }
  }
  return (
    <section className="account-section" aria-labelledby="account-help-title">
      <h2 id="account-help-title">Private account requests</h2>
      <p>Request privacy access, review of an account restriction, or urgent safety review. Requests are stored for the Tryit operator; check their status here.</p>
      <form onSubmit={(event) => { void submit(event); }}>
        <div className="field"><label htmlFor="request-category">Request category</label><select id="request-category" value={category} disabled={busy} onChange={(event) => { const value=event.currentTarget.value; if(value==='privacy'||value==='account_review'||value==='urgent_safety') setCategory(value); }}><option value="account_review">Account review</option><option value="privacy">Privacy request</option><option value="urgent_safety">Urgent safety review</option></select></div>
        <div className="field"><label htmlFor="request-note">Account request note</label><textarea id="request-note" value={note} maxLength={2000} disabled={busy} aria-describedby="request-privacy" onChange={(event) => { setNote(event.currentTarget.value); setMessage(''); }} /></div>
        <p id="request-privacy">Use plain text. Do not include email, phone numbers, credentials, tokens or private project content.</p>
        <div className="auth-actions"><button className="button button-primary" disabled={busy} type="submit">Record account request</button><button className="button button-secondary" type="button" disabled={busy} onClick={() => { void refresh(); }}>Check existing requests</button></div>
        {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
      </form>
      <p>Recent requests (up to 20)</p><ul className="account-requests">{requests.map((request) => <li key={request.id}><strong>{request.category.replaceAll('_',' ')}</strong> · {request.state}<p>{request.note}</p><span>Receipt {request.id}</span></li>)}</ul>
    </section>
  );
}
export function HelpPage({ auth, gateway }: HelpProps) {
  const state = useSyncExternalStore(auth.subscribe, auth.snapshot);
  const key = state.kind === 'account' ? (state.account.status === 'active' ? `${state.account.profile.githubId}:${state.account.status}` : `${state.account.githubId ?? state.account.status}:${state.account.status}`) : state.kind;
  return (
    <article className="profile-page prose"><p className="eyebrow">Using Tryit</p><h1>Help</h1>
      <section aria-labelledby="about-tryit"><h2 id="about-tryit">About Tryit</h2><p>Make something. Let people try it. Tryit is a place to discover projects and give their makers useful feedback.</p><p>Makers host their products elsewhere. Tryit brings the listings and conversations together. Open a demo, explain what you tried, and tell the maker where you got stuck.</p></section>
      <h2>Publish and get feedback</h2><p>Save a private draft, add your live demo and public GitHub repository, then preview and publish. Screenshots are optional. Votes and accounts that clicked Try live measure activity on Tryit, not external product users or signups.</p><p><Link to="/submit">Publish a project</Link> · <Link to="/">Explore projects</Link> · <Link to="/rules">Community rules</Link></p>
      <h2>Account recovery and support</h2>
      <p><Link to="/account/actions">Your private action notices and review requests</Link> work while your account is restricted. <Link to="/contact">Contact and response coverage</Link>.</p><h2>Lost access to GitHub?</h2><p>Recover the same GitHub account to regain access to Tryit. Account ownership follows the stable GitHub account ID.</p>
      <p><a href="https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/recovering-your-account-if-you-lose-your-2fa-credentials" target="_blank" rel="noopener noreferrer">GitHub account recovery guide</a> · <a href="https://github.com/password_reset" target="_blank" rel="noopener noreferrer">GitHub password recovery</a></p>
      <p><Link to="/settings">Account privacy, sessions and closure</Link> remain available to signed-in restricted accounts.</p>
      {state.kind==='account' && gateway ? <AccountRequestForm key={key} gateway={gateway} /> : <p><Link to="/sign-in?next=%2Fhelp">Sign in with GitHub</Link> to access private account requests. Public browsing and the recovery guide remain available.</p>}
    </article>
  );
}
