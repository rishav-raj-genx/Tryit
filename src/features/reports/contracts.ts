export const reportCategories = ['harmful_link','impersonation','harassment','privacy_leak','spam','suspected_unlawful','rights'] as const;
export type ReportCategory = typeof reportCategories[number];
export type TargetType = 'project' | 'comment' | 'account';
export type Severity = 'urgent' | 'high' | 'normal';
export type CaseStatus = 'open' | 'in_review' | 'actioned' | 'dismissed' | 'duplicate';
export interface ReportInput { readonly requestId: string; readonly targetType: TargetType; readonly targetId: string; readonly category: ReportCategory; readonly context: string }
export interface ReportReceipt { readonly receiptId: string; readonly receivedAt: string }
export interface CaseCursor { readonly createdAt: string; readonly id: string }
export interface QueueFilter { readonly severity: Severity | null; readonly status: CaseStatus | null; readonly since: string | null; readonly until: string | null; readonly cursor: CaseCursor | null }
export interface ReportCase { readonly id: string; readonly targetType: TargetType; readonly targetId: string; readonly category: ReportCategory; readonly context: string; readonly severity: Severity; readonly status: CaseStatus; readonly direct: boolean; readonly revision: number; readonly createdAt: string }
export interface CasePage { readonly items: readonly ReportCase[]; readonly nextCursor: CaseCursor | null }
export interface ReportTarget { readonly type: TargetType; readonly id: string; readonly revision: number; readonly state: string; readonly visibility: string; readonly text: string; readonly projectId: string | null }
export interface CaseDetail { readonly case: ReportCase; readonly target: ReportTarget | null }
export class ReportError extends Error {
 readonly status: 400 | 403 | 409 | 429 | 503;
 constructor(status: 400 | 403 | 409 | 429 | 503) { super('Report request could not be completed.'); this.name='ReportError';this.status=status; }
}
export function reportRecord(value: unknown): value is Record<string,unknown> { return typeof value==='object'&&value!==null&&!Array.isArray(value); }
export function reportUuid(value: unknown): value is string { return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value); }
function exact(value: unknown,keys: readonly string[]): value is Record<string,unknown> { return reportRecord(value)&&Object.keys(value).length===keys.length&&keys.every(key=>key in value); }
function date(value: unknown): value is string { return typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/.test(value)&&Number.isFinite(Date.parse(value)); }
function text(value: unknown,limit: number): value is string { return typeof value==='string'&&Array.from(value).length<=limit&&!/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\r\n\t]/g,'')); }
function target(value: unknown): value is TargetType { return value==='project'||value==='comment'||value==='account'; }
function category(value: unknown): value is ReportCategory { return reportCategories.some(entry=>entry===value); }
export function severity(value: unknown): value is Severity { return value==='urgent'||value==='high'||value==='normal'; }
export function caseStatus(value: unknown): value is CaseStatus { return value==='open'||value==='in_review'||value==='actioned'||value==='dismissed'||value==='duplicate'; }
export function parseReportInput(value: unknown,allowAccount=false): ReportInput {
 if(!exact(value,['requestId','targetType','targetId','category','context'])||!reportUuid(value['requestId'])||!reportUuid(value['targetId'])||!target(value['targetType'])||(!allowAccount&&value['targetType']==='account')||!category(value['category'])||!text(value['context'],500))throw new ReportError(400);
 return {requestId:value['requestId'],targetType:value['targetType'],targetId:value['targetId'],category:value['category'],context:value['context'].replace(/\r\n?/g,'\n').trim()};
}
export function parseReceipt(value: unknown): ReportReceipt {
 if(!exact(value,['receiptId','receivedAt'])||!reportUuid(value['receiptId'])||!date(value['receivedAt']))throw new ReportError(503);
 return {receiptId:value['receiptId'],receivedAt:value['receivedAt']};
}
export function parseCase(value: unknown): ReportCase {
 if(!exact(value,['id','targetType','targetId','category','context','severity','status','direct','revision','createdAt'])||!reportUuid(value['id'])||!reportUuid(value['targetId'])||!target(value['targetType'])||!category(value['category'])||!text(value['context'],500)||!severity(value['severity'])||!caseStatus(value['status'])||typeof value['direct']!=='boolean'||typeof value['revision']!=='number'||!Number.isSafeInteger(value['revision'])||value['revision']<0||!date(value['createdAt']))throw new ReportError(503);
 return {id:value['id'],targetType:value['targetType'],targetId:value['targetId'],category:value['category'],context:value['context'],severity:value['severity'],status:value['status'],direct:value['direct'],revision:value['revision'],createdAt:value['createdAt']};
}
export function parseCasePage(value: unknown): CasePage {
 if(!exact(value,['items','nextCursor'])||!Array.isArray(value['items'])||value['items'].length>20)throw new ReportError(503);
 const items=value['items'].map(parseCase);if(new Set(items.map(row=>row.id)).size!==items.length)throw new ReportError(503);
 const point=value['nextCursor'];if(point!==null&&(!exact(point,['createdAt','id'])||!reportUuid(point['id'])||!date(point['createdAt'])))throw new ReportError(503);
 return {items,nextCursor:point===null?null:{createdAt:point['createdAt'] as string,id:point['id'] as string}};
}
export function parseReportTarget(value: unknown): ReportTarget | null {
 if(value===null)return null;
 if(!exact(value,['type','id','revision','state','visibility','text','projectId'])||!target(value['type'])||!reportUuid(value['id'])||typeof value['revision']!=='number'||!Number.isSafeInteger(value['revision'])||value['revision']<0||!text(value['state'],30)||!text(value['visibility'],30)||typeof value['text']!=='string'||Array.from(value['text']).length>10000||!(value['projectId']===null||reportUuid(value['projectId'])))throw new ReportError(503);
 return {type:value['type'],id:value['id'],revision:value['revision'],state:value['state'],visibility:value['visibility'],text:value['text'],projectId:value['projectId']};
}
export function parseCaseDetail(value: unknown): CaseDetail | null {
 if(value===null)return null;if(!exact(value,['case','target']))throw new ReportError(503);
 return {case:parseCase(value['case']),target:parseReportTarget(value['target'])};
}
