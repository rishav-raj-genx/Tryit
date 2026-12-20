import { useParticipationBlocked } from '../operations/context';
import {ReportAction} from '../reports/Reports';
import { feedDestination } from '../projects/navigation';
import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { engagementEvent } from '../engagement/contracts';
import { errorText, feedbackLength, type CommentCursor, type CommentInput, type CommentPage, type CommentResult, type CommentsGateway, type Feedback } from './contracts';
import { CommentWriter, type WriterState } from './writer';
interface CommentsProps { readonly projectId: string; readonly gateway: CommentsGateway; readonly member: boolean; readonly makerUsername: string; readonly threadId: string | null }
type Composer = { readonly kind: 'create'; readonly commentId: string; readonly parentId: string | null } | { readonly kind: 'edit'; readonly commentId: string; readonly revision: number };
type ReadState = { readonly kind: 'loading' | 'error' | 'missing' } | { readonly kind: 'ready'; readonly page: CommentPage };
function fresh(): Composer { return { kind: 'create', commentId: crypto.randomUUID(), parentId: null }; }
function time(value: string): string { return new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }); }
interface ItemProps { readonly item: Feedback; readonly disabled: boolean; readonly onEdit: (item: Feedback) => void; readonly onDelete: (item: Feedback) => void; readonly onReply?: (item: Feedback) => void }
function CommentItem({ item, disabled, onEdit, onDelete, onReply }: ItemProps) {
  return <article className="feedback-item" id={`comment-${item.commentId}`} tabIndex={-1}><p className="feedback-author"><Link to={`/u/${item.author.githubId}`}>{item.author.displayName}</Link> <span>@{item.author.githubUsername}</span></p>
    <p className="feedback-body">{item.body}</p><p className="metric-definition"><time dateTime={item.createdAt}>{time(item.createdAt)}</time> IST{item.revision > 0 && item.updatedAt !== item.createdAt && <> · edited <time dateTime={item.updatedAt}>{time(item.updatedAt)}</time> IST</>}</p>
    <div className="feedback-actions">{onReply && <button type="button" className="text-link" onClick={() => { onReply(item); }} disabled={disabled}>Reply to feedback</button>}
      {item.canEdit && <><button type="button" className="text-link" onClick={() => { onEdit(item); }} disabled={disabled}>Edit feedback</button><button type="button" className="text-link" onClick={() => { onDelete(item); }} disabled={disabled}>Delete feedback</button></>}<ReportAction type="comment" id={item.commentId}/></div>
  </article>;
}
export function Comments({ projectId, gateway, member, makerUsername, threadId }: CommentsProps) {
  const participationBlocked = useParticipationBlocked();
  const navigate = useNavigate();
  const location = useLocation();
  const focusedThread = useRef<string | null>(null);
  const [read, setRead] = useState<ReadState>({ kind: 'loading' });
  const [cursor, setCursor] = useState<CommentCursor | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [composer, setComposer] = useState<Composer>(fresh);
  const [body, setBody] = useState('');
  const [makerTag, setMakerTag] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState<Feedback | null>(null);
  const [write, setWrite] = useState<WriterState>({ busy: false, uncertain: false, issue: null });
  const writer = useRef<CommentWriter | null>(null);
  const pending = useRef<CommentInput | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  useEffect(() => {
    const control = new CommentWriter(gateway); writer.current = control;
    const unsubscribe = control.subscribe(() => { setWrite(control.snapshot()); });
    return () => { control.dispose(); unsubscribe(); };
  }, [gateway]);
  useEffect(() => {
    const request = new AbortController();
    void (threadId ? gateway.thread(projectId, threadId, request.signal, member) : gateway.comments(projectId, cursor, request.signal, member)).then(page => { if (!request.signal.aborted) setRead(page ? { kind: 'ready', page } : { kind: 'missing' }); }, () => { if (!request.signal.aborted) setRead({ kind: 'error' }); });
    const refresh = (): void => { setRead({ kind: 'loading' }); setAttempt(value => value + 1); };
    const visible = (): void => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', visible);
    return () => { request.abort(); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [gateway, projectId, member, cursor, attempt, threadId]);
  useEffect(() => { if (threadId && read.kind === 'ready' && focusedThread.current !== threadId) { const target=document.getElementById(`comment-${threadId}`);if(target){target.focus();focusedThread.current=threadId;} } },[threadId,read]);
  const blocked = write.busy || write.uncertain;
  const items = read.kind === 'ready' ? read.page.roots.flatMap(root => [root, ...root.replies]) : [];
  const latest = items.find(item => item.commentId === composer.commentId);
  const replyUnavailable = composer.kind === 'create' && composer.parentId !== null && !items.some(item => item.commentId === composer.parentId && item.parentId === null);
  const accept = (input: CommentInput, result: CommentResult): void => {
    pending.current = null;
    if (input.action !== 'delete') { setBody(''); setMakerTag(null); setComposer(fresh()); }
    setDeleting(null); setCursor(null); setRead({ kind: 'loading' }); setAttempt(value => value + 1);
    setNotice(result.state === 'deleted' ? 'Feedback deleted.' : result.unresolvedNames.length ? `Feedback saved. These names stayed plain text: ${result.unresolvedNames.map(name => '@' + name).join(', ')}.` : 'Feedback saved.');
    window.dispatchEvent(new Event(engagementEvent(projectId)));
    if (threadId && input.action === 'create' && input.parentId === null) void navigate(`/p/${projectId}`,{state:{fromFeed:feedDestination(location.state)}});
  };
  const send = async (input: CommentInput): Promise<void> => {
    const current = writer.current;
    if (!current || current.snapshot().busy || current.snapshot().uncertain) return;
    pending.current = input; setNotice('');
    const result = await current.submit(input);
    if (result) accept(input, result); else if (!current.snapshot().uncertain) pending.current = null;
  };
  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const identity = { projectId, commentId: composer.commentId, requestId: crypto.randomUUID() };
    void send(composer.kind === 'create' ? { ...identity, action: 'create', expectedRevision: 0, parentId: composer.parentId, body, makerUsername: makerTag }
      : { ...identity, action: 'edit', expectedRevision: composer.revision, body, makerUsername: makerTag });
  };
  const open = (item: Feedback, edit: boolean): void => {
    if (body.trim()) { setNotice('Save or cancel your current draft before opening another editor.'); textarea.current?.focus(); return; }
    setComposer(edit ? { kind: 'edit', commentId: item.commentId, revision: item.revision } : { kind: 'create', commentId: crypto.randomUUID(), parentId: item.commentId });
    setBody(edit ? item.body : ''); setMakerTag(null); setDeleting(null); setNotice(''); textarea.current?.focus();
  };
  return <section className="feedback" aria-label="Project feedback"><h2>Feedback</h2>{threadId && <Link className="text-link" to={`/p/${projectId}`} state={{fromFeed:feedDestination(location.state)}}>All feedback</Link>}
    <p>Plain text, 1–2,000 characters. Use separate @GitHub usernames, up to three distinct names. Unknown or ambiguous names stay plain text; email addresses and URL fragments do not tag accounts.</p>
    {member ? <form onSubmit={submit} className="feedback-form"><label htmlFor={fieldId}>{composer.kind === 'edit' ? 'Edit your feedback' : composer.parentId ? 'Reply to feedback' : 'Your feedback'}</label>
      <textarea id={fieldId} ref={textarea} rows={5} value={body} maxLength={4000} readOnly={blocked} aria-describedby={`${fieldId}-help`} onChange={event => { const value = event.target.value; setBody(value); if (makerTag && !new RegExp(`(^|\\s)@${makerTag}(?=$|[\\s,.!?;:)])`, 'i').test(value)) setMakerTag(null); }}/>
      <p id={`${fieldId}-help`} className="metric-definition">{feedbackLength(body)}/2,000 characters. Replies have one level. Each thread accepts up to 20 replies.</p>
      <button type="button" className="button button-secondary" disabled={blocked} onClick={() => { setBody(value => value + (value && !/\s$/.test(value) ? ' ' : '') + '@' + makerUsername + ' '); setMakerTag(makerUsername); textarea.current?.focus(); }}>Tag maker @{makerUsername}</button>
      {makerTag && <button type="button" className="text-link" disabled={blocked} onClick={() => { setBody(value => value.replace(new RegExp(`(^|\\s)@${makerTag}(?=$|[\\s,.!?;:)])`, 'gi'), '$1').trim()); setMakerTag(null); }}>Clear maker tag</button>}
      {replyUnavailable && <p role="alert">The reply parent is unavailable on this page. Your draft is kept; return to it or cancel the reply.</p>}
      <div className="feedback-actions"><button className="button button-primary" disabled={blocked || participationBlocked || read.kind !== 'ready' || replyUnavailable || !body.trim() || feedbackLength(body) > 2000}>{write.busy ? 'Saving feedback…' : composer.kind === 'edit' ? 'Save feedback edit' : composer.parentId ? 'Post reply' : 'Post feedback'}</button>
        <button type="button" className="button button-secondary" disabled={blocked} onClick={() => { setBody(''); setMakerTag(null); setComposer(fresh()); setDeleting(null); setNotice('Draft cancelled.'); }}>Cancel draft</button></div>
      {write.issue === 'conflict' && composer.kind === 'edit' && latest?.canEdit && <button type="button" className="button button-secondary" onClick={() => { setComposer({ kind: 'edit', commentId: latest.commentId, revision: latest.revision }); setNotice('Current revision selected. Your draft is kept; review the saved text below before applying it.'); }}>Use latest revision with my draft</button>}
    </form> : <p><Link to={`/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`}>Sign in with GitHub</Link> to leave feedback or reply.</p>}
    <p role="status" aria-live="polite">{write.busy ? 'Saving feedback…' : notice}</p>
    {write.issue && <p role="alert">{errorText[write.issue]}</p>}
    {write.uncertain && <button className="button button-secondary" disabled={write.busy} onClick={() => { const input = pending.current; if (input && writer.current) void writer.current.retry().then(result => { if (result) accept(input, result); }); }}>Retry same feedback submission</button>}
    {deleting && <div className="feedback-confirm" role="group" aria-label="Confirm feedback deletion"><p>Delete this feedback? Deleting a root also removes its replies from public view.</p><button className="button button-secondary" disabled={blocked} onClick={() => { void send({ action: 'delete', projectId, commentId: deleting.commentId, requestId: crypto.randomUUID(), expectedRevision: deleting.revision }); }}>Confirm delete feedback</button><button type="button" className="text-link" disabled={blocked} onClick={() => { setDeleting(null); }}>Keep feedback</button></div>}
    {read.kind === 'loading' && <p role="status">Loading feedback…</p>}
    {read.kind === 'missing' && <p role="status">Feedback is unavailable for this project.</p>}
    {read.kind === 'error' && <div role="alert"><p>Feedback could not be loaded.</p><button className="button button-secondary" onClick={() => { setRead({ kind: 'loading' }); setAttempt(value => value + 1); }}>Retry feedback</button></div>}
    {read.kind === 'ready' && <><p className="metric-definition">{read.page.contributors} distinct feedback {read.page.contributors === 1 ? 'contributor' : 'contributors'}. Active non-owner authors count once across visible feedback and replies; deleted or hidden parents and content do not count.</p>
      {read.page.roots.length === 0 ? <p>No visible feedback on this page.</p> : <ol className="feedback-threads">{read.page.roots.map(root => <li key={root.commentId}><CommentItem item={root} disabled={blocked || !member} onReply={item => { open(item, false); }} onEdit={item => { open(item, true); }} onDelete={item => { setDeleting(item); }}/>
        {root.replies.length > 0 && <ol className="feedback-replies" aria-label="Replies">{root.replies.map(reply => <li key={reply.commentId}><CommentItem item={reply} disabled={blocked || !member} onEdit={item => { open(item, true); }} onDelete={item => { setDeleting(item); }}/></li>)}</ol>}</li>)}</ol>}
      <div className="feedback-actions">{cursor && <button type="button" className="button button-secondary" onClick={() => { setRead({ kind: 'loading' }); setCursor(null); }}>Newest feedback</button>}{read.page.nextCursor && <button type="button" className="button button-secondary" onClick={() => { setRead({ kind: 'loading' }); setCursor(read.page.nextCursor); }}>Older feedback</button>}</div></>}
  </section>;
}
