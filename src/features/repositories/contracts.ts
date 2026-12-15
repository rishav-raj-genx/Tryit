import { canonicalProjectUrl } from '../projects/contracts';
export interface RepositorySnapshot {
  readonly repositoryId: string;
  readonly canonicalUrl: string;
  readonly fullName: string;
  readonly description: string | null;
  readonly language: string | null;
  readonly stars: number;
  readonly pushedAt: string | null;
  readonly fork: boolean;
  readonly archived: boolean;
}
export type RepositoryStatus = 'verified' | 'inaccessible' | 'identity_mismatch' | 'rate_limited' | 'unavailable' | 'malformed';
export interface RepositoryResult {
  readonly status: RepositoryStatus;
  readonly snapshot: RepositorySnapshot | null;
  readonly checkedAt: string | null;
}
export function repositoryAlias(value: unknown): string {
  const alias = canonicalProjectUrl(value, true);
  if (!alias) throw new Error('A repository URL is required.');
  return alias;
}
export interface RepositoryView {
  readonly status: 'verified' | 'stale' | 'inaccessible' | 'identity_mismatch' | 'unavailable';
  readonly snapshot: RepositorySnapshot | null;
  readonly checkedAt: string | null;
  readonly nextRefreshAt: string | null;
  readonly refreshAllowed: boolean;
  readonly refreshPending: boolean;
}
export type RepositoryRequest =
  | { readonly projectId: string; readonly purpose: 'publish'; readonly expectedRevision: number }
  | { readonly projectId: string; readonly purpose: 'change'; readonly expectedRevision: number; readonly url: string }
  | { readonly projectId: string; readonly purpose: 'refresh' };
function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function instant(value: unknown): value is string { return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)); }
export function parseRepositoryView(value: unknown): RepositoryView {
  if (!object(value) || !['verified','stale','inaccessible','identity_mismatch','unavailable'].includes(String(value['status'])) || typeof value['refreshAllowed'] !== 'boolean' || typeof value['refreshPending'] !== 'boolean'
    || (value['checkedAt'] !== null && !instant(value['checkedAt'])) || (value['nextRefreshAt'] !== null && !instant(value['nextRefreshAt']))) throw new Error('Invalid repository metadata.');
  const status=value['status'];if(status!=='verified'&&status!=='stale'&&status!=='inaccessible'&&status!=='identity_mismatch'&&status!=='unavailable')throw new Error('Invalid repository metadata.');
  let snapshot:RepositorySnapshot|null=null;const raw=value['snapshot'];
  if(raw!==null){
    if(status!=='verified'&&status!=='stale')throw new Error('Suppressed repository metadata.');
    if(!object(raw)||typeof raw['repositoryId']!=='string'||!/^[1-9][0-9]{0,15}$/.test(raw['repositoryId'])||!Number.isSafeInteger(Number(raw['repositoryId']))
      ||typeof raw['canonicalUrl']!=='string'||typeof raw['fullName']!=='string'||raw['canonicalUrl']!=='https://github.com/'+raw['fullName']
      ||repositoryAlias(raw['canonicalUrl'])!==raw['canonicalUrl'].toLowerCase()||(raw['description']!==null&&(typeof raw['description']!=='string'||Array.from(raw['description']).length>4000))
      ||(raw['language']!==null&&(typeof raw['language']!=='string'||Array.from(raw['language']).length>100))||typeof raw['stars']!=='number'||!Number.isSafeInteger(raw['stars'])||raw['stars']<0
      ||(raw['pushedAt']!==null&&!instant(raw['pushedAt']))||typeof raw['fork']!=='boolean'||typeof raw['archived']!=='boolean'||value['checkedAt']===null)throw new Error('Invalid repository metadata.');
    snapshot={repositoryId:raw['repositoryId'],canonicalUrl:raw['canonicalUrl'],fullName:raw['fullName'],description:raw['description'],language:raw['language'],stars:raw['stars'],pushedAt:raw['pushedAt'],fork:raw['fork'],archived:raw['archived']};
  }else if(status==='verified'||status==='stale')throw new Error('Missing repository metadata.');
  return{status,snapshot,checkedAt:value['checkedAt'],nextRefreshAt:value['nextRefreshAt'],refreshAllowed:value['refreshAllowed'],refreshPending:value['refreshPending']};
}
