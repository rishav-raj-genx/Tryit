import type { PublicProfile } from '../auth/contracts';
import { projectId, record, timestamp } from '../projects/queries';
export interface InboxCursor { readonly createdAt: string; readonly id: string }
export type NoticeReason = 'feedback' | 'reply' | 'mention';
export interface InboxNotice { readonly noticeId: string; readonly createdAt: string; readonly readAt: string | null; readonly reasons: readonly NoticeReason[]; readonly projectId: string; readonly projectTitle: string; readonly commentId: string; readonly rootId: string; readonly actor: PublicProfile }
export interface Unread { readonly unread: number; readonly asOf: string }
export interface InboxPage extends Unread { readonly items: readonly InboxNotice[]; readonly nextCursor: InboxCursor | null }
export interface InboxGateway {
 readonly unread: (signal: AbortSignal) => Promise<Unread>;
 readonly inbox: (cursor: InboxCursor | null, signal: AbortSignal) => Promise<InboxPage>;
 readonly markRead: (id: string, signal: AbortSignal) => Promise<void>;
}
function fail(): never { throw new Error('Inbox unavailable.'); }
export function parseUnread(value: unknown): Unread {
 if (!record(value) || !timestamp(value['asOf']) || typeof value['unread'] !== 'number' || !Number.isSafeInteger(value['unread']) || value['unread'] < 0) return fail();
 return { unread: value['unread'], asOf: value['asOf'] };
}
export function parseInbox(value: unknown): InboxPage {
 const counts = parseUnread(value);
 if (!record(value) || Object.keys(value).some(key => !['unread','asOf','items','nextCursor'].includes(key)) || !Array.isArray(value['items']) || value['items'].length > 20) return fail();
 const seen = new Set<string>();
 const items = value['items'].map((item: unknown): InboxNotice => {
  if (!record(item) || Object.keys(item).length !== 9 || Object.keys(item).some(key => !['noticeId','createdAt','readAt','reasons','projectId','projectTitle','commentId','rootId','actor'].includes(key))
   || !projectId(item['noticeId']) || seen.has(item['noticeId']) || !projectId(item['projectId']) || !projectId(item['commentId']) || !projectId(item['rootId']) || !timestamp(item['createdAt'])
   || item['readAt'] !== null && (!timestamp(item['readAt']) || Date.parse(item['readAt']) < Date.parse(item['createdAt']))
   || typeof item['projectTitle'] !== 'string' || !item['projectTitle'].trim() || Array.from(item['projectTitle']).length > 80 || !Array.isArray(item['reasons']) || item['reasons'].length < 1 || item['reasons'].length > 3) return fail();
  const reasons = item['reasons'].map((reason: unknown): NoticeReason => { if (reason !== 'feedback' && reason !== 'reply' && reason !== 'mention') return fail(); return reason; });
  if (new Set(reasons).size !== reasons.length) return fail();
  const actor = item['actor'];
  if (!record(actor) || Object.keys(actor).length !== 3 || typeof actor['displayName'] !== 'string' || !actor['displayName'].trim() || Array.from(actor['displayName']).length > 80 || typeof actor['githubId'] !== 'string' || !/^[1-9][0-9]{0,19}$/.test(actor['githubId']) || typeof actor['githubUsername'] !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(actor['githubUsername'])) return fail();
  seen.add(item['noticeId']);
  return { noticeId:item['noticeId'],createdAt:item['createdAt'],readAt:item['readAt'],reasons,projectId:item['projectId'],projectTitle:item['projectTitle'],commentId:item['commentId'],rootId:item['rootId'],actor:{displayName:actor['displayName'],githubId:actor['githubId'],githubUsername:actor['githubUsername']} };
 });
 const cursor = value['nextCursor'];
 if (cursor !== null && (!record(cursor) || Object.keys(cursor).length !== 2 || !timestamp(cursor['createdAt']) || !projectId(cursor['id']))) return fail();
 return { ...counts,items,nextCursor:cursor === null ? null : {createdAt:cursor['createdAt'] as string,id:cursor['id'] as string} };
}
export function threadLink(notice: InboxNotice): string { return `/p/${notice.projectId}?thread=${notice.commentId}#comment-${notice.commentId}`; }
