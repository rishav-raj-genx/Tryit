import { ProjectError } from '../projects/contracts';
import { projectId, record, timestamp } from '../projects/queries';
import { rankingPeriod, type RankingPeriod } from '../rankings/contracts';
export type Tier = 'purple' | 'green' | 'gold';
export interface PeriodAward {
  readonly type: RankingPeriod;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly projectId: string;
  readonly title: string;
  readonly votes: number;
  readonly scoredProjects: number;
}
export interface TierProgress {
  readonly minimumDays: number;
  readonly requiredProjects: number;
  readonly votesEach: number;
  readonly feedbackEach: number;
  readonly requiredSupporters: number;
  readonly requiredMonths: number;
  readonly projects: number;
  readonly supporters: number;
  readonly months: number;
}
export interface RecognitionProgress { readonly days: number; readonly green: TierProgress; readonly gold: TierProgress }
export interface MakerRecognition {
  readonly githubId: string;
  readonly asOf: string;
  readonly tier: Tier;
  readonly progress: RecognitionProgress | null;
  readonly page: number;
  readonly totalAwards: number;
  readonly nextPage: number | null;
  readonly awards: readonly PeriodAward[];
}
export interface RecognitionGateway {
  readonly recognition: (githubId: string, page: number, signal: AbortSignal, owner: boolean) => Promise<MakerRecognition | null>;
}
export function tier(value: unknown): value is Tier { return value === 'purple' || value === 'green' || value === 'gold'; }
export function tierName(value: Tier): string { return value === 'gold' ? 'Gold · Distinguished' : value === 'green' ? 'Green · Established' : 'Purple · Maker'; }
export function awardName(value: RankingPeriod): string { return value === 'week' ? 'Week Winner' : value === 'month' ? 'Month Winner' : 'Year Winner'; }
export function nonnegative(value: unknown, maximum = Number.MAX_SAFE_INTEGER): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum; }
function invalid(): never { throw new ProjectError('unavailable'); }
export function parseAward(value: unknown): PeriodAward | null {
  if (value === null) return null;
  if (!record(value) || !rankingPeriod(value['type']) || !timestamp(value['startsAt']) || !timestamp(value['endsAt']) || Date.parse(value['startsAt']) >= Date.parse(value['endsAt'])
    || !projectId(value['projectId']) || typeof value['title'] !== 'string' || !value['title'].trim() || Array.from(value['title']).length > 60
    || !nonnegative(value['votes']) || value['votes'] < (value['type'] === 'week' ? 10 : value['type'] === 'month' ? 25 : 50)
    || !nonnegative(value['scoredProjects']) || value['scoredProjects'] < 5) return invalid();
  return { type: value['type'], startsAt: value['startsAt'], endsAt: value['endsAt'], projectId: value['projectId'], title: value['title'], votes: value['votes'], scoredProjects: value['scoredProjects'] };
}
function parseProgress(value: unknown, gold: boolean): TierProgress {
  if (!record(value) || value['minimumDays'] !== (gold ? 180 : 60) || value['requiredProjects'] !== (gold ? 5 : 3) || value['votesEach'] !== (gold ? 40 : 15)
    || value['feedbackEach'] !== (gold ? 8 : 3) || value['requiredSupporters'] !== (gold ? 150 : 40) || value['requiredMonths'] !== (gold ? 4 : 2)
    || !nonnegative(value['projects']) || !nonnegative(value['supporters']) || !nonnegative(value['months'])) return invalid();
  return { minimumDays: gold ? 180 : 60, requiredProjects: gold ? 5 : 3, votesEach: gold ? 40 : 15, feedbackEach: gold ? 8 : 3,
    requiredSupporters: gold ? 150 : 40, requiredMonths: gold ? 4 : 2, projects: value['projects'], supporters: value['supporters'], months: value['months'] };
}
export function parseRecognition(value: unknown, githubId: string, page: number, owner: boolean): MakerRecognition | null {
  if (value === null) return null;
  if (!record(value) || value['githubId'] !== githubId || !timestamp(value['asOf']) || !tier(value['tier']) || value['page'] !== page || !nonnegative(page, 4999)
    || !nonnegative(value['totalAwards']) || !Array.isArray(value['awards']) || value['awards'].length > 10
    || value['nextPage'] !== (value['totalAwards'] > (page + 1) * 10 && page < 4999 ? page + 1 : null)) return invalid();
  let progress: RecognitionProgress | null = null;
  if (owner) {
    const raw = value['progress'];
    if (!record(raw) || !nonnegative(raw['days'])) return invalid();
    progress = { days: raw['days'], green: parseProgress(raw['green'], false), gold: parseProgress(raw['gold'], true) };
  } else if (value['progress'] !== null) return invalid();
  const asOf = value['asOf'];
  const awards = value['awards'].map((entry: unknown): PeriodAward => { const award = parseAward(entry); if (!award || Date.parse(award.endsAt) > Date.parse(asOf)) return invalid(); return award; });
  if (awards.length !== Math.min(10, Math.max(0, value['totalAwards'] - page * 10)) || new Set(awards.map(award => award.type + ':' + award.startsAt)).size !== awards.length) return invalid();
  return { githubId, asOf: value['asOf'], tier: value['tier'], progress, page, totalAwards: value['totalAwards'], nextPage: value['totalAwards'] > (page + 1) * 10 && page < 4999 ? page + 1 : null, awards };
}
