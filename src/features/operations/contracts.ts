import { fetchWithDeadline } from '../../lib/request';
import type { Database } from '../../lib/database.types';

export interface OperatingStatus {
  readonly participationPaused: boolean;
  readonly message: string;
  readonly revision: number;
  readonly changedAt: string;
}
export interface OperatingGateway {
  readonly status: (signal: AbortSignal) => Promise<OperatingStatus>;
}
interface GatewayOptions {
  readonly origin: string;
  readonly key: string;
  readonly browser: Pick<Window, 'fetch'>;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function parseOperatingStatus(value: unknown): OperatingStatus {
  if (!record(value)) throw new Error('Service status is unavailable.');
  const row = value;
  if (Object.keys(row).length !== 4 || Object.keys(row).some(key => !['participationPaused','message','revision','changedAt'].includes(key))) {
    throw new Error('Service status is unavailable.');
  }
  if (typeof row['participationPaused'] !== 'boolean' || typeof row['message'] !== 'string' || Array.from(row['message']).length > 160
    || /[\p{Cc}]/u.test(row['message']) || (row['participationPaused'] ? !row['message'].trim() : row['message'] !== '')
    || typeof row['revision'] !== 'number' || !Number.isSafeInteger(row['revision']) || row['revision'] < 0 || row['revision'] > 2147483647
    || typeof row['changedAt'] !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(row['changedAt']) || !Number.isFinite(Date.parse(row['changedAt']))) throw new Error('Service status is unavailable.');
  return { participationPaused: row['participationPaused'], message: row['message'], revision: row['revision'], changedAt: row['changedAt'] };
}
export function createOperatingGateway({origin,key,browser}: GatewayOptions): OperatingGateway {
  return {status: async (signal: AbortSignal): Promise<OperatingStatus> => {
    const rpc = 'get_operating_status' satisfies keyof Database['public']['Functions'];
    const response = await fetchWithDeadline(browser.fetch.bind(browser),`${origin}/rest/v1/rpc/${rpc}`,{
      method:'POST',cache:'no-store',headers:{apikey:key,'content-type':'application/json'},body:'{}',signal,
    });
    if (!response.ok) throw new Error('Service status is unavailable.');
    const value: unknown = await response.json();
    return parseOperatingStatus(value);
  }};
}
