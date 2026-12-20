import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { feedDestination } from '../projects/navigation';
import type { AuthController } from '../auth/controller';
import { threadLink, type InboxCursor, type InboxGateway, type InboxPage, type Unread } from './contracts';
interface InboxState { readonly key: string; readonly count: Unread | null; readonly page: InboxPage | null; readonly error: boolean }
interface InboxContextValue { readonly active: boolean; readonly state: InboxState; readonly busy: boolean; readonly marking: string | null; readonly markError: boolean; readonly cursor: InboxCursor | null; readonly refresh: () => void; readonly page: (cursor: InboxCursor | null) => void; readonly mark: (id: string) => void }
const InboxContext = createContext<InboxContextValue | null>(null);
interface ProviderProps { readonly auth: AuthController; readonly gateway: InboxGateway | null; readonly children: ReactNode }
export function InboxProvider({ auth, gateway, children }: ProviderProps) {
 const account = useSyncExternalStore(auth.subscribe,auth.snapshot);
 const active = account.kind === 'account' && account.account.status === 'active';
 const actor = active ? account.account.profile.githubId : '';
 const location = useLocation();
 return <InboxSession key={actor} active={active} gateway={gateway} navigation={`${location.key}:${location.pathname}:${location.search}`} inside={location.pathname === '/inbox'}>{children}</InboxSession>;
}
interface SessionProps { readonly active: boolean; readonly gateway: InboxGateway | null; readonly navigation: string; readonly inside: boolean; readonly children: ReactNode }
function InboxSession({ active,gateway,navigation,inside,children }: SessionProps) {
 const [state,setState] = useState<InboxState>({key:'',count:null,page:null,error:false});
 const [attempt,setAttempt] = useState(0);
 const [cursor,setCursor] = useState<InboxCursor | null>(null);
 const [marking,setMarking] = useState<string | null>(null);
 const [markError,setMarkError] = useState(false);
 const markingRef = useRef<string | null>(null);
 const lifetime = useRef<AbortController | null>(null);
 useEffect(() => { const request = new AbortController();lifetime.current=request;return () => { request.abort(); }; },[]);
 useEffect(() => {
  if (!active || !gateway) return;
  const request = new AbortController();
  const accept = (count: Unread,page: InboxPage | null): void => { if (!request.signal.aborted) setState({key:navigation,count,page,error:false}); };
  const reject = (): void => { if (!request.signal.aborted) setState({key:navigation,count:null,page:null,error:true}); };
  if (inside) void gateway.inbox(cursor,request.signal).then(value=>{accept(value,value);},reject);
  else void gateway.unread(request.signal).then(value=>{accept(value,null);},reject);
  return () => { request.abort(); };
 },[active,gateway,navigation,inside,cursor,attempt]);
 const refresh = (): void => { setState({key:'',count:null,page:null,error:false});setAttempt(value=>value+1); };
 useEffect(() => {
  const refresh = (): void => { setState({key:'',count:null,page:null,error:false});setAttempt(value=>value+1); };
  const visible = (): void => { if (document.visibilityState === 'visible') refresh(); };
  window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',visible);
  return () => { window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',visible); };
 },[]);
 const mark = (id: string): void => {
  const request = lifetime.current;
  if (!active || !gateway || !request || request.signal.aborted || markingRef.current) return;
  markingRef.current=id;setMarking(id);setMarkError(false);
  void gateway.markRead(id,request.signal).then(() => { if (!request.signal.aborted) { setMarkError(false);refresh(); } },() => { if (!request.signal.aborted) { setMarkError(true);refresh(); } }).finally(() => { if (!request.signal.aborted) { markingRef.current=null;setMarking(null); } });
 };
 const current = active && !gateway ? {key:navigation,count:null,page:null,error:true} : state.key === navigation ? state : {key:'',count:null,page:null,error:false};
 return <InboxContext value={{active,state:current,busy:active && !!gateway && !current.count && !current.error,marking,markError,cursor,refresh,page:(point)=>{setState({key:'',count:null,page:null,error:false});setCursor(point);},mark}}>{children}</InboxContext>;
}
function useInbox(): InboxContextValue { const value=useContext(InboxContext);if (!value) throw new Error('Inbox provider missing.');return value; }
export function InboxLink() {
 const inbox=useInbox(); const location=useLocation(); const unread=inbox.state.count?.unread;
 return inbox.active ? <NavLink to="/inbox" aria-label={unread === undefined ? 'Inbox' : `Inbox (${String(unread)} unread)`} state={{fromFeed:feedDestination(location.state)}}>Inbox{unread !== undefined && unread > 0 && <span className="unread-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}</NavLink> : null;
}
function time(value: string): string { return new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}); }
export function InboxPageView() {
 const inbox=useInbox();const page=inbox.state.page;const location=useLocation();
 return <section className="prose inbox" aria-label="Your inbox"><h1>Inbox</h1><p>Notices for maker feedback, replies and new mentions. Multiple reasons from one event produce one notice. Your own actions do not notify you. Unavailable content is excluded on every refresh.</p>
  {!inbox.active ? <p>Continue with an active GitHub account to read your inbox.</p> : <>
   {inbox.busy && <p role="status">Loading inbox…</p>}
   {inbox.state.error && <p role="alert">The inbox could not be loaded. Try refreshing.</p>}
   {inbox.markError && <p role="alert">Read status could not be confirmed. The inbox has been rechecked; retry Mark read if it is still unread.</p>}
   <button className="button button-secondary" onClick={inbox.refresh}>Refresh inbox</button>
   {page && <><p role="status">{page.unread} unread {page.unread === 1 ? 'notice' : 'notices'} as of <time dateTime={page.asOf}>{time(page.asOf)}</time> IST.</p>
    {page.items.length === 0 ? <p>No visible notices on this page.</p> : <ol className="inbox-items">{page.items.map(notice=><li key={notice.noticeId}><p><Link to={`/u/${notice.actor.githubId}`}>{notice.actor.displayName}</Link> @{notice.actor.githubUsername} · {notice.reasons.map(reason=>reason === 'feedback' ? 'maker feedback' : reason === 'reply' ? 'reply' : 'mention').join(', ')}</p><Link className="text-link" to={threadLink(notice)} state={{fromFeed:feedDestination(location.state)}}>Open thread in {notice.projectTitle}</Link><p><time dateTime={notice.createdAt}>{time(notice.createdAt)}</time> IST · {notice.readAt ? 'Read' : 'Unread'}</p>{!notice.readAt && <button className="button button-secondary" disabled={inbox.marking !== null} onClick={()=>{inbox.mark(notice.noticeId);}}>{inbox.marking === notice.noticeId ? 'Marking read…' : 'Mark read'}</button>}</li>)}</ol>}
    {inbox.cursor && <button className="button button-secondary" onClick={()=>{inbox.page(null);}}>Newest notices</button>}{page.nextCursor && <button className="button button-secondary" onClick={()=>{inbox.page(page.nextCursor);}}>Older notices</button>}
   </>}
  </>}
 </section>;
}
