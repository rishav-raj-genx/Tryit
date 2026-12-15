import { projectId, record, timestamp } from '../projects/queries';
import { ProjectError } from '../projects/contracts';
export interface OwnVote { readonly on: boolean; readonly revision: number }
export interface ClickDate { readonly date: string; readonly accounts: number }
export interface ClickMetrics {
  readonly accounts: number;
  readonly firstDate: string | null;
  readonly lastDate: string | null;
  readonly dates: readonly ClickDate[];
  readonly moreDates: boolean;
}
export interface Engagement {
  readonly projectId: string;
  readonly asOf: string;
  readonly publishedAt: string;
  readonly votes: number;
  readonly feedbackContributors: number;
  readonly ownVote: OwnVote | null;
  readonly clicks: ClickMetrics | null;
}
export interface VoteInput { readonly projectId: string; readonly requestId: string; readonly on: boolean; readonly expectedRevision: number }
export interface EngagementGateway {
  readonly engagement: (id: string, signal: AbortSignal, member: boolean) => Promise<Engagement | null>;
  readonly setVote: (input: VoteInput, signal: AbortSignal) => Promise<Engagement>;
  readonly recordClick: (id: string, signal: AbortSignal) => Promise<boolean>;
}
function fail(): never { throw new ProjectError('unavailable'); }
function integer(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function date(value: unknown): value is string { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value; }
function clickMetrics(value: unknown): ClickMetrics | null {
  if (value === null) return null;
  if (!record(value) || !integer(value['accounts']) || !Array.isArray(value['dates']) || value['dates'].length > 31
    || typeof value['moreDates'] !== 'boolean' || !(value['firstDate'] === null || date(value['firstDate'])) || !(value['lastDate'] === null || date(value['lastDate']))) return fail();
  const dates = value['dates'].map((entry: unknown): ClickDate => {
    if (!record(entry) || !date(entry['date']) || !integer(entry['accounts']) || entry['accounts'] === 0 || Object.keys(entry).length !== 2) return fail();
    return { date: entry['date'], accounts: entry['accounts'] };
  });
  if ((value['accounts'] === 0) !== (value['firstDate'] === null && value['lastDate'] === null) || dates.some((entry, index) => index > 0 && entry.date >= (dates[index - 1]?.date ?? ''))
    || dates.reduce((total, entry) => total + entry.accounts, 0) > value['accounts']) return fail();
  return { accounts: value['accounts'], firstDate: value['firstDate'], lastDate: value['lastDate'], dates, moreDates: value['moreDates'] };
}
export function parseEngagement(value: unknown): Engagement {
  if (!record(value) || Object.keys(value).some(key => !['projectId', 'asOf', 'publishedAt', 'votes', 'feedbackContributors', 'ownVote', 'clicks'].includes(key))
    || !projectId(value['projectId']) || !timestamp(value['asOf']) || !timestamp(value['publishedAt']) || !integer(value['votes']) || !integer(value['feedbackContributors'])) return fail();
  const own = value['ownVote'];
  if (own !== null && (!record(own) || typeof own['on'] !== 'boolean' || !integer(own['revision']) || Object.keys(own).length !== 2)) return fail();
  return { projectId: value['projectId'], asOf: value['asOf'], publishedAt: value['publishedAt'], votes: value['votes'], feedbackContributors: value['feedbackContributors'], ownVote: own === null ? null : { on: own['on'] as boolean, revision: own['revision'] as number }, clicks: clickMetrics(value['clicks']) };
}
export function engagementEvent(id: string): string { return `tryit:engagement:${id}`; }
