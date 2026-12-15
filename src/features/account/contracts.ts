export interface AccountPrivacy {
  readonly status: 'active' | 'pending' | 'suspended' | 'closed';
  readonly role: 'member' | 'admin';
  readonly githubId: string;
  readonly githubUsername: string;
  readonly displayName: string | null;
  readonly activatedAt: string | null;
}
export type RequestCategory = 'privacy' | 'account_review' | 'urgent_safety';
export interface AccountRequest {
  readonly id: string;
  readonly category: RequestCategory;
  readonly note: string;
  readonly state: 'open' | 'reviewed';
}
export interface AccountRequestInput { readonly requestId: string; readonly category: RequestCategory; readonly note: string }
export interface AccountGateway {
  readonly privacy: (signal: AbortSignal) => Promise<AccountPrivacy>;
  readonly requests: (signal: AbortSignal) => Promise<readonly AccountRequest[]>;
  readonly submitRequest: (input: AccountRequestInput, signal: AbortSignal) => Promise<void>;
  readonly close: (signal: AbortSignal) => Promise<void>;
}
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
export function parsePrivacy(value: unknown): AccountPrivacy {
  if (!record(value) || !['active','pending','suspended','closed'].includes(String(value['status']))
    || (value['role'] !== 'member' && value['role'] !== 'admin') || typeof value['githubId'] !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value['githubId'])
    || typeof value['githubUsername'] !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(value['githubUsername'])
    || (value['displayName'] !== null && typeof value['displayName'] !== 'string') || (value['activatedAt'] !== null && typeof value['activatedAt'] !== 'string')) throw new Error('Account data unavailable.');
  const status=value['status'];
  if(status!=='active'&&status!=='pending'&&status!=='suspended'&&status!=='closed') throw new Error('Invalid account state.');
  return { status, role:value['role'],githubId:value['githubId'],githubUsername:value['githubUsername'],displayName:value['displayName'],activatedAt:value['activatedAt'] };
}
export function parseRequests(value: unknown): readonly AccountRequest[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error('Account requests unavailable.');
  return value.map((row: unknown) => {
    if (!record(row) || typeof row['id']!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(row['id']) || typeof row['note']!=='string' || Array.from(row['note']).length>1000
      || (row['category']!=='privacy'&&row['category']!=='account_review'&&row['category']!=='urgent_safety')
      || (row['state']!=='open'&&row['state']!=='reviewed')) throw new Error('Account requests unavailable.');
    return {id:row['id'],note:row['note'],category:row['category'],state:row['state']};
  });
}
