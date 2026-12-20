import { refreshOperatingStatus } from '../../lib/operating-status-event';
import { projectId, record, timestamp } from '../projects/queries';
import type { PublicProfile } from '../auth/contracts';
export interface CommentCursor { readonly createdAt: string; readonly id: string }
export interface Feedback {
  readonly commentId: string;
  readonly projectId: string;
  readonly parentId: string | null;
  readonly body: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly author: PublicProfile;
  readonly canEdit: boolean;
}
export interface FeedbackRoot extends Feedback { readonly replies: readonly Feedback[] }
export interface CommentPage { readonly projectId: string; readonly asOf: string; readonly contributors: number; readonly roots: readonly FeedbackRoot[]; readonly nextCursor: CommentCursor | null }
interface MutationIdentity { readonly projectId: string; readonly commentId: string; readonly requestId: string; readonly expectedRevision: number }
export type CommentInput = MutationIdentity & (
  | { readonly action: 'create'; readonly body: string; readonly parentId: string | null; readonly makerUsername: string | null }
  | { readonly action: 'edit'; readonly body: string; readonly makerUsername: string | null }
  | { readonly action: 'delete' }
);
export interface CommentResult { readonly commentId: string; readonly revision: number; readonly state: 'visible' | 'deleted'; readonly unresolvedNames: readonly string[] }
export interface CommentsGateway {
  readonly thread: (id: string, comment: string, signal: AbortSignal, member: boolean) => Promise<CommentPage | null>;
  readonly comments: (id: string, cursor: CommentCursor | null, signal: AbortSignal, member: boolean) => Promise<CommentPage | null>;
  readonly mutateComment: (input: CommentInput, signal: AbortSignal) => Promise<CommentResult>;
}
export type CommentErrorKind = 'paused' | 'validation' | 'conflict' | 'denied' | 'limited' | 'thread_full' | 'mention_limit' | 'unavailable';
export class CommentError extends Error {
  constructor(readonly kind: CommentErrorKind) { super(`Feedback ${kind}.`); this.name = 'CommentError'; }
}
export function commentError(value: unknown): CommentError {
  const code = record(value) ? value['code'] : null;
  if (code === 'PT503') { refreshOperatingStatus(); return new CommentError('paused'); }
  return new CommentError(typeof code === 'string' && (code.startsWith('22') || code === 'PGRST102') ? 'validation' : code === '40001' ? 'conflict' : code === '42501' ? 'denied' : code === '54000' ? 'limited' : code === 'P0501' ? 'thread_full' : code === 'P0502' ? 'mention_limit' : 'unavailable');
}
function fail(): never { throw new CommentError('unavailable'); }
function integer(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function username(value: unknown): value is string { return typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(value); }
export function feedbackLength(body: string): number { return Array.from(body).length; }
function parseFeedback(value: unknown, project: string, parent: string | null): Feedback {
  if (!record(value) || Object.keys(value).some(key => !['commentId','projectId','parentId','body','revision','createdAt','updatedAt','author','canEdit'].includes(key))
    || !projectId(value['commentId']) || value['projectId'] !== project || value['parentId'] !== parent
    || typeof value['body'] !== 'string' || feedbackLength(value['body']) < 1 || feedbackLength(value['body']) > 2000
    || !integer(value['revision']) || !timestamp(value['createdAt']) || !timestamp(value['updatedAt']) || typeof value['canEdit'] !== 'boolean') return fail();
  const author = value['author'];
  if (!record(author) || Object.keys(author).length !== 3 || typeof author['githubId'] !== 'string' || !/^[1-9][0-9]{0,19}$/.test(author['githubId'])
    || !username(author['githubUsername']) || typeof author['displayName'] !== 'string' || !author['displayName'].trim() || Array.from(author['displayName']).length > 80) return fail();
  return { commentId:value['commentId'], projectId:project, parentId:parent, body:value['body'], revision:value['revision'], createdAt:value['createdAt'], updatedAt:value['updatedAt'], canEdit:value['canEdit'],
    author:{githubId:author['githubId'],githubUsername:author['githubUsername'],displayName:author['displayName']} };
}
export function parseCommentPage(value: unknown, project: string): CommentPage {
  if (!record(value) || Object.keys(value).some(key=>!['projectId','asOf','contributors','roots','nextCursor'].includes(key)) || value['projectId']!==project || !timestamp(value['asOf'])
    || !integer(value['contributors']) || !Array.isArray(value['roots']) || value['roots'].length>5) return fail();
  const seen = new Set<string>();
  const roots = value['roots'].map((entry: unknown): FeedbackRoot => {
    if (!record(entry) || !Array.isArray(entry['replies']) || entry['replies'].length>20) return fail();
    const {replies: children,...fields}=entry;
    const root=parseFeedback(fields,project,null);
    if(seen.has(root.commentId))return fail();seen.add(root.commentId);
    const replies=children.map((reply:unknown):Feedback=>{const result=parseFeedback(reply,project,root.commentId);if(seen.has(result.commentId))return fail();seen.add(result.commentId);return result;});
    return {...root,replies};
  });
  const cursor=value['nextCursor'];
  if(cursor!==null&&(!record(cursor)||Object.keys(cursor).length!==2||!timestamp(cursor['createdAt'])||!projectId(cursor['id'])))return fail();
  return {projectId:project,asOf:value['asOf'],contributors:value['contributors'],roots,nextCursor:cursor===null?null:{createdAt:cursor['createdAt'] as string,id:cursor['id'] as string}};
}
export function parseCommentResult(value:unknown,comment:string):CommentResult{
  if(!record(value)||Object.keys(value).length!==4||value['commentId']!==comment||!integer(value['revision'])||(value['state']!=='visible'&&value['state']!=='deleted')||!Array.isArray(value['unresolvedNames'])||value['unresolvedNames'].length>3)return fail();
  const unresolvedNames=value['unresolvedNames'].map((name:unknown):string=>{if(!username(name)||name!==name.toLowerCase())return fail();return name;});
  if(new Set(unresolvedNames).size!==unresolvedNames.length)return fail();
  return{commentId:comment,revision:value['revision'],state:value['state'],unresolvedNames};
}
export const errorText:Readonly<Record<CommentErrorKind,string>>={
  paused:'New feedback changes are temporarily paused. Your draft is kept; try again after activity resumes.',
  validation:'Use 1–2,000 plain-text characters and at most three separate @GitHub usernames.',
  conflict:'Feedback or the maker identity changed. Refresh and review your draft before saving again.',
  denied:'This account, feedback or parent is unavailable. Your draft is kept.',
  limited:'Too many feedback changes. Wait a minute before trying again; the hourly limit may take longer.',
  thread_full:'This thread has reached 20 replies. Start new feedback instead.',
  mention_limit:'The hourly mention-recipient limit was reached. Remove tags or wait before trying again.',
  unavailable:'The submission could not be confirmed. Your draft is kept; retry the same submission.',
};
